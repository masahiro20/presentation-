import { describe, expect, it } from 'vitest';
import { joineryBounds, joineryClash, joineryDefault, joineryFrom, joineryParts, facingWalls, normalizeJoinery, sideWalls, slideJoinery, snapJoinery, splitLengths, syncJoineryNiches, JOINERY_KINDS } from '../src/core/joinery';
import * as THREE from 'three';
import { buildFurniture, furnitureDims } from '../src/scene/furniture';
import type { BuildingModel, Floor, FurnitureItem, JoinerySpec } from '../src/core/types';

const spec = (o: Partial<JoinerySpec> & Pick<JoinerySpec, 'kind'>): JoinerySpec => ({ ...joineryDefault(o.kind), ...o });
const uniq = (a: number[]) => [...new Set(a.map((x) => Math.round(x * 2) / 2))].sort((p, q) => p - q);
const near = (have: number[], want: number[], tol = 1) => want.filter((w) => !have.some((h) => Math.abs(h - w) <= tol));

describe('造作: 実際の造作図の寸法を 1mm 以内で再現する', () => {
  it('背の高い収納（総幅 4,222.5・幕板 50・台輪 150・両開き・上下 2 段・左右に見切り）', () => {
    const s = spec({ kind: 'storage', w: 4222.5, d: 650, h: 2400, t: 20, fillL: 42.5, fillR: 42.5, cols: [978.5, 1200, 980, 979], leaf: 2, rows: [{ h: 1850, front: 'door' }, { h: 350, front: 'door' }], skirt: 150, topFill: 50 });
    const parts = joineryParts(s);
    const b = joineryBounds(parts);
    expect([b.u1 - b.u0, b.v1 - b.v0, b.y1 - b.y0]).toEqual([4222.5, 650, 2400]);
    const doors = parts.filter((p) => p.role === 'door');
    expect(doors).toHaveLength(16);
    // 図面の扉の割りの線（左端から）。扉の隙間の真ん中で比べる
    const mids = uniq(doors.flatMap((p) => [p.u0 - b.u0 - 1.5, p.u1 - b.u0 + 1.5]));
    expect(near(mids, [1021, 1621, 2221, 2710.5, 3201, 3690.5], 1)).toEqual([]);
    expect(near(uniq(doors.flatMap((p) => [p.y0, p.y1])), [150, 2350, 2000 + 1.5, 2000 - 1.5], 0.5)).toEqual([]);
  });
  it('壁面収納（幅 4,440・高さ 3,100・7 枚扉・可動棚 5 枚・棚の奥行 350）', () => {
    const s = spec({ kind: 'storage', w: 4440, d: 440, h: 3100, t: 20, cols: 7, rows: [{ h: 0, front: 'door' }], skirt: 0, shelfAt: [620, 1040, 1460, 1880, 2300], shelfD: 350 });
    const parts = joineryParts(s);
    const b = joineryBounds(parts);
    expect([b.u1 - b.u0, b.v1 - b.v0, b.y1 - b.y0]).toEqual([4440, 440, 3100]);
    expect(parts.filter((p) => p.role === 'door')).toHaveLength(7);
    const sh = parts.filter((p) => p.role === 'shelf' && p.y1 < 3000);
    expect(sh).toHaveLength(35);
    expect(uniq(sh.map((p) => p.y1))).toEqual([620, 1040, 1460, 1880, 2300]);
    expect(uniq(sh.map((p) => p.v1))).toEqual([350]);
  });
  it('開いた可動棚（幅 1,440・奥行 450・高さ 2,620・5 枚）', () => {
    const s = spec({ kind: 'shelf', w: 1440, d: 450, h: 2620, base: 0, t: 20, legs: 'panel', shelfAt: [320, 690, 1060, 1430, 1800] });
    const b = joineryBounds(joineryParts(s));
    expect([b.u1 - b.u0, b.v1, b.y1]).toEqual([1440, 450, 2620]);
    expect(joineryParts(s).filter((p) => p.role === 'shelf').map((p) => [p.y0, p.y1])).toEqual([[300, 320], [670, 690], [1040, 1060], [1410, 1430], [1780, 1800]]);
  });
  it('3 枚扉の収納（棚の間隔 370・板 30・最上段 870）と、5 列 3 段の収納', () => {
    const mid = joineryParts(spec({ kind: 'storage', w: 2130, d: 600, h: 2500, t: 30, cols: 3, rows: [{ h: 0, front: 'door' }], skirt: 0, shelfAt: [430, 830, 1230, 1630] }));
    const tops = uniq(mid.filter((p) => p.role === 'shelf' || p.role === 'bottom').map((p) => p.y1));
    expect(tops).toEqual([30, 430, 830, 1230, 1630, 2500]);
    // 図面の記入: 棚板の間の空き 370
    expect([430 - 30 - 30, 830 - 30 - 430, 1230 - 30 - 830, 1630 - 30 - 1230]).toEqual([370, 370, 370, 370]);
    const side = joineryParts(spec({ kind: 'storage', w: 2000, d: 600, h: 2500, cols: 5, rows: [{ h: 830, front: 'door' }, { h: 800, front: 'door' }, { h: 870, front: 'door' }], skirt: 0, tiers: 0 })).filter((p) => p.role === 'door');
    expect(side).toHaveLength(15);
    expect(near(uniq(side.map((p) => p.u0 + 1000 - 1.5)), [400, 800, 1200, 1600])).toEqual([]);
  });
  it('固定カウンター（厚 50・天端 700）・受付カウンター（天板 100）・作業台（天板と側板 70）・固定棚（厚 30・天端 1,500）', () => {
    const fix = joineryBounds(joineryParts(spec({ kind: 'counter', w: 5450, d: 600, h: 50, base: 650, topT: 50, legs: 'none' })));
    expect([fix.y0, fix.y1, fix.v1, fix.u1 - fix.u0]).toEqual([650, 700, 600, 5450]);
    const island = joineryParts(spec({ kind: 'counter', w: 2420, d: 1100, h: 900, base: 0, topT: 70, legs: 'waterfall' }));
    expect(joineryBounds(island)).toEqual({ u0: -1210, u1: 1210, v0: 0, v1: 1100, y0: 0, y1: 900 });
    expect(island.filter((p) => p.role === 'side').map((p) => p.u1 - p.u0)).toEqual([70, 70]);
    const sh = joineryBounds(joineryParts(spec({ kind: 'shelf', w: 565, d: 400, h: 30, base: 1470, t: 30, tiers: 1 })));
    expect([sh.y0, sh.y1, sh.v1]).toEqual([1470, 1500, 400]);
  });
});

describe('造作: 寸法の決まり', () => {
  it('どの種類も、外形は幅・奥行・高さ・取付高さに一致し、板どうしは重ならない', () => {
    for (const [kind] of JOINERY_KINDS) {
      const s = joineryDefault(kind);
      const parts = joineryParts(s);
      const b = joineryBounds(parts);
      expect(Math.abs(b.u1 - b.u0 - s.w - 2 * s.overS), kind).toBeLessThan(0.01);
      expect(Math.abs(b.y1 - s.base - s.h), kind).toBeLessThan(0.01);
      expect(Math.abs(b.v1 - b.v0 - s.d - (kind === 'kitchenWall' ? 2 : 1) * s.overF), kind).toBeLessThan(0.01);
      for (const [i, p] of parts.entries())
        for (const q of parts.slice(i + 1)) {
          const o = Math.min(Math.min(p.u1, q.u1) - Math.max(p.u0, q.u0), Math.min(p.v1, q.v1) - Math.max(p.v0, q.v0), Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0));
          expect(o, `${kind} ${p.role}×${q.role}`).toBeLessThan(0.5);
        }
    }
  });
  it('割付は、足りない・余る分を最後で合わせ、合計が必ず総幅になる', () => {
    expect(splitLengths(1000, 4)).toEqual([250, 250, 250, 250]);
    expect(splitLengths(1000, [300, 300])).toEqual([300, 700]);
    expect(splitLengths(1000, [300, 300, 900])).toEqual([300, 300, 400]);
    expect(splitLengths(1000, [700, 600, 100])).toEqual([700, 300]);
  });
  it('0.5mm 刻みにそろえ、壊れた数字でも形が成り立つ', () => {
    expect(normalizeJoinery(spec({ kind: 'storage', w: 4222.48 })).w).toBe(4222.5);
    const bad = normalizeJoinery({ ...joineryDefault('storage'), w: NaN, h: -5, t: 1e9 });
    expect([bad.w, bad.h, bad.t]).toEqual([1800, 6, 150]);
    expect(joineryParts(bad).every((p) => p.u1 > p.u0 && p.v1 > p.v0 && p.y1 > p.y0)).toBe(true);
  });
  it('カウンターは、支えを変えても天端の高さが変わらない', () => {
    const a = normalizeJoinery(spec({ kind: 'counter', h: 30, base: 690, topT: 30, legs: 'bracket' }));
    const b = normalizeJoinery({ ...a, legs: 'panel' });
    const c = normalizeJoinery({ ...b, legs: 'none' });
    for (const s of [a, b, c]) expect(s.base + s.h).toBe(720);
    expect([b.base, c.h]).toEqual([0, 30]);
  });
  it('図面から読んだカウンターは、幅と奥行だけを「根拠あり」にする', () => {
    const s = joineryFrom({ id: 'pj1_1', kind: 'builtin', variant: 'counter', x: 0, y: 0, rot: 0, w: 1.82, d: 0.45 }, { w: 1.82, d: 0.45 })!;
    expect([s.kind, s.w, s.d, s.from]).toEqual(['counter', 1820, 450, 'plan']);
    expect(s.known).toEqual(['w', 'd']);
  });
});

/** 4,000 × 3,000 の部屋（壁の厚み 120）。北の壁の真ん中に窓、東の壁に戸 */
const room = (): Floor => {
  const P = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];
  return {
    level: 1, label: '1F', elevation: 0, height: 2900, ceilingHeight: 2400, outline: [P], stairs: [],
    walls: P.map((a, i) => ({ id: `w${i}`, a, b: P[(i + 1) % 4], thickness: 120, exterior: true })),
    openings: [
      { id: 'o1', wallId: 'w0', kind: 'window', t0: 1500, t1: 2500, sill: 900, height: 1100 },
      { id: 'o2', wallId: 'w1', kind: 'door', t0: 1000, t1: 1800, sill: 0, height: 2000 },
    ],
    rooms: [{ id: 'r', name: '洋室', type: 'bedroom', polygon: P, area: 12 }],
  } as unknown as Floor;
};
const place = (x: number, y: number, rot: number, j: JoinerySpec): FurnitureItem => ({ id: 'u1', kind: 'builtin', x, y, rot, joinery: j });

describe('造作: 3D', () => {
  it('描いた形の端から端までが、指定の寸法と一致する（自動で詰めたり押し戻したりしない）。平面図の外形も同じ', () => {
    const f = room();
    f.elevation = 500;
    // 壁に食い込む位置に置いても、そのまま描く（知らせは joineryClash が出す）
    const it = { ...place(1500, 60, 0, spec({ kind: 'storage', w: 3222.5, d: 650, h: 2350, leaf: 2 })), w: 3.2225, d: 0.65 };
    const m = { name: '', northAngleDeg: 0, floors: [f], furniture: [{ level: 1, items: [it] }] } as unknown as BuildingModel;
    const { mb } = buildFurniture(m);
    const box = new THREE.Box3();
    mb.build(() => new THREE.MeshBasicMaterial(), { name: 'f' }).traverse((o) => o.name !== 'f' && (o as THREE.Mesh).isMesh && box.expandByObject(o));
    const mm = [box.min.x, box.max.x, box.min.y, box.max.y, box.min.z, box.max.z].map((v) => v * 1000);
    for (const [i, want] of [1500 - 1611.25, 1500 + 1611.25, 500, 2850, 60, 710].entries()) expect(Math.abs(mm[i] - want)).toBeLessThan(0.1);
    expect(furnitureDims(it)).toEqual({ w: 3.2225, d: 0.65, v0: 0 });
  });
});

describe('造作: 吸着とぶつかり', () => {
  it('壁の面にぴったり付き、角の近くでは横の壁にも付く', () => {
    const f = room();
    const j = spec({ kind: 'counter', w: 1000 });
    const a = snapJoinery(f, place(0, 0, 0, j), { x: 2000, y: 400 })!;
    expect([a.x, a.y, Math.abs(a.rot)]).toEqual([2000, 60, 0]);
    const b = snapJoinery(f, place(0, 0, 0, j), { x: 590, y: 300 })!;
    expect(b.x - 500).toBeCloseTo(60, 6);
  });
  it('斜めの壁でも、左右の端が壁から 1mm もずれない', () => {
    const f = room();
    f.walls = [{ id: 's', a: { x: 0, y: 0 }, b: { x: 4000, y: 1273 }, thickness: 105, exterior: true }] as Floor['walls'];
    const s = snapJoinery(f, place(0, 0, 0, spec({ kind: 'counter', w: 3000 })), { x: 1800, y: 1200 })!;
    const r = (s.rot * Math.PI) / 180;
    for (const u of [-1500, 1500]) {
      const p = { x: s.x + Math.cos(r) * u, y: s.y + Math.sin(r) * u };
      const L = Math.hypot(4000, 1273);
      expect(Math.abs(Math.abs((p.x * -1273 + p.y * 4000) / L) - 52.5)).toBeLessThan(0.05);
    }
  });
  it('窓・戸・天井・コンセントに掛かれば知らせ、掛からなければ何も出さない', () => {
    const f = room();
    const at = (j: JoinerySpec, x = 2000) => joineryClash(f, place(x, 60, 0, j)).map((c) => c.what);
    expect(at(spec({ kind: 'counter', w: 1200 }))).toEqual([]);
    expect(at(spec({ kind: 'storage', w: 1200, h: 2100 }))).toEqual(['window']);
    expect(at(spec({ kind: 'storage', w: 1200, h: 2500 }))).toEqual(['ceiling', 'window']);
    f.outlets = [{ id: 'c1', x: 2100, y: 60, rot: 0, h: 250 }];
    expect(at(spec({ kind: 'storage', w: 1200, h: 800 }))).toEqual(['outlet']);
    expect(at(spec({ kind: 'counter', w: 1200 }))).toEqual([]);
    const byDoor = joineryClash(f, place(3940, 1400, 90, spec({ kind: 'storage', w: 600, h: 800 })));
    expect(byDoor.map((c) => c.what)).toContain('door');
    const far = joineryClash(f, place(3940, 2500, 90, spec({ kind: 'counter', w: 600 })));
    expect(far).toEqual([]);
  });
  it('壁に食い込む・ほかの造作と重なるのも知らせる', () => {
    const f = room();
    const a = place(700, 60, 0, spec({ kind: 'storage', w: 1400, h: 800 }));
    expect(joineryClash(f, a).map((c) => [c.what, c.mm])).toEqual([['wall', 60]]);
    const b = { ...place(1500, 60, 0, spec({ kind: 'storage', w: 600, h: 800 })), id: 'u2' };
    expect(joineryClash(f, { ...a, x: 900 }, [b]).some((c) => c.what === 'item')).toBe(true);
    // 棚の下にカウンターを入れるのは、ぶつかりではない
    const over = { ...place(900, 60, 0, spec({ kind: 'shelf', w: 1000, base: 1000 })), id: 'u3' };
    expect(joineryClash(f, { ...a, x: 900 }, [over])).toEqual([]);
  });
  it('左右・前後の壁の面までの距離（通路の幅）', () => {
    const f = room();
    const it = place(2000, 1000, 180, spec({ kind: 'counter', w: 1200, d: 600 }));
    const side = sideWalls(f, it, 600);
    const face = facingWalls(f, it, 1200);
    for (const [have, want] of [[side.left, -1940], [side.right, 1940], [face.back, -1940], [face.front, 940]]) expect(have).toBeCloseTo(want!, 6);
    const p = slideJoinery(it, 100, -50);
    expect([p.x, p.y].map(Math.round)).toEqual([1900, 1050]);
  });
  it('ニッチは壁に開き、消すと元に戻る。図面から読んだニッチには触らない', () => {
    const f = room();
    const read = { id: 'nc1_1', a: { x: 1, y: 1 }, b: { x: 2, y: 1 }, dir: { x: 0, y: -1 }, depth: 90, sill: 900, height: 300 };
    f.niches = [read];
    const it = place(700, 60, 0, spec({ kind: 'niche', w: 600, d: 80 }));
    const m = { floors: [f], furniture: [{ level: 1, items: [it] }] } as unknown as BuildingModel;
    expect(syncJoineryNiches(m)).toBe(true);
    expect(f.niches).toHaveLength(2);
    expect(f.niches[1]).toMatchObject({ a: { x: 400, y: 60 }, b: { x: 1000, y: 60 }, depth: 80, sill: 1100, height: 300 });
    expect(f.niches[1].dir.y).toBe(-1);
    expect(syncJoineryNiches(m)).toBe(false);
    expect(joineryClash(f, it)).toEqual([]);
    expect(joineryClash(f, { ...it, joinery: { ...it.joinery!, d: 110 } }).map((c) => c.what)).toEqual(['depth']);
    m.furniture![0].items = [];
    syncJoineryNiches(m);
    expect(f.niches).toEqual([read]);
  });
});
