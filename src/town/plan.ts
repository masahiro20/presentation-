/** 想定の街並みの割り付け（入力 → 部品の配置）。純粋な関数で、同じ入力からはいつも同じ結果になる */
import { centroid } from './geom';
import { planHouse, type HouseLook } from './house';
import { balancePhoto, findTrees, readPhoto, roofTone, type PhotoRead } from './photoRead';
import { buildRoadField, roadDist, type RoadField } from './roadField';
import { houseIndex, planStreet, siteGap, type StreetPlan } from './street';
import { inRing, ringSigned } from './geom';
import type { EN, TownInput } from './types';

export interface TownTree {
  e: number;
  n: number;
  y: number;
  /** 樹冠の半径・高さ (m) */
  r: number;
  h: number;
  seed: number;
}

export interface TownPlan {
  houses: HouseLook[];
  field: RoadField | null;
  photo: PhotoRead | null;
  street: StreetPlan;
  /** 木（位置と大きさは写真から。高さは推測） */
  trees: TownTree[];
  /** 出どころごとの数（画面の説明・点検に使う） */
  summary: { buildings: number; roofFromPhoto: number; roofColorFromPhoto: number; treesFromPhoto: number; roadsMeasured: number; assumedParts: number };
}

export function planTown(raw: TownInput): TownPlan {
  const i = raw.photo ? { ...raw, photo: balancePhoto(raw.photo, raw.roads.map((r) => r.pts)) } : raw;
  const field = i.roads.length ? buildRoadField(i.roads, i.edges, i.radius, i.light ? 0.5 : 0.36) : null;
  const photo = i.photo ? readPhoto(i.photo, i.buildings.map((b) => b.ring)) : null;
  // 隣の建物までの空きを早く引く
  const G = 24;
  const cells = new Map<string, EN[][]>();
  for (const b of i.buildings) {
    const es = b.ring.map((p) => p.e);
    const ns = b.ring.map((p) => p.n);
    for (let x = Math.floor(Math.min(...es) / G); x <= Math.floor(Math.max(...es) / G); x++)
      for (let y = Math.floor(Math.min(...ns) / G); y <= Math.floor(Math.max(...ns) / G); y++) {
        const k = `${x},${y}`;
        const l = cells.get(k);
        if (l) l.push(b.ring);
        else cells.set(k, [b.ring]);
      }
  }
  const hitRing = (p: EN, self: EN[]) => (cells.get(`${Math.floor(p.e / G)},${Math.floor(p.n / G)}`) ?? []).some((r) => r !== self && inRing(p, r));
  const houses = i.buildings.map((b) => {
    const clearance = (p: EN, out: EN) => {
      for (const d of [0.2, 0.45, 0.8, 1.2, 1.7, 2.3]) if (hitRing({ e: p.e + out.e * d, n: p.n + out.n * d }, b.ring)) return d;
      return Infinity;
    };
    const roadNear = (p: EN) => (field ? roadDist(field, p) : -p.n * 0.001);
    const rc = i.photo ? roofTone(i.photo, b.ring) : null;
    const h = planHouse(b, { photo: i.photo, roofColor: rc, roadNear, clearance, light: i.light });
    // スマホなど: 遠目に分からない細かい部品（樋・室外機・幕板・庇・シャッターの箱・細い格子）を省く
    if (i.light) h.boxes = h.boxes.filter((x) => !/downpipe|aircon|band|hood|shutter/.test(x.part) && !(x.part === 'balcony' && x.lx < 0.04));
    return h;
  });
  const ctx = { field, houses, groundY: i.groundY, site: i.site, house: i.house, radius: i.radius, light: i.light };
  const street = planStreet(ctx);
  const near = houseIndex(houses);
  const trees: TownTree[] = [];
  if (i.photo && photo) {
    const ok = (q: EN) => {
      if (Math.hypot(q.e, q.n) > i.radius - 4) return false;
      const gap = siteGap(ctx, q);
      if (gap < 1.2) return false;
      if (field) {
        // 車道の真ん中には植えない（道に張り出した枝は、縁の外の幹に寄せる）
        const d = roadDist(field, q);
        if (d > 1.1) return false;
      }
      return near(q, 0.5).every((h) => ringSigned(q, h.ring) > 0.25);
    };
    for (const t of findTrees(i.photo, photo, ok, i.light ? 90 : 260)) {
      const seed = (Math.round((t.e + 500) * 10) * 73856093) ^ (Math.round((t.n + 500) * 10) * 19349663);
      // 家の近くでは、樹冠が壁にめり込まない大きさに
      const gap = Math.min(...near(t, 4).map((h) => ringSigned(t, h.ring)), siteGap(ctx, t), 9);
      const r = Math.min(t.r, Math.max(0.7, gap + 0.45));
      const k = ((seed >>> 3) % 100) / 100;
      trees.push({ e: t.e, n: t.n, y: i.groundY(t.e, t.n), r, h: r < 1.1 ? 1.5 + r * 1.1 + k * 0.6 : 1.7 + r * (1.75 + k * 0.6), seed: seed >>> 0 });
    }
  }
  const boxes = houses.reduce((a, h) => a + h.boxes.length, 0) + street.boxes.length;
  return {
    houses,
    field,
    photo,
    street,
    trees,
    summary: {
      buildings: houses.length,
      roofFromPhoto: houses.filter((h) => h.prov.roofKind === 'photo').length,
      roofColorFromPhoto: houses.filter((h) => h.prov.roofColor === 'photo').length,
      treesFromPhoto: trees.length,
      roadsMeasured: field ? field.roads.filter((r) => r.measured).length : 0,
      assumedParts: boxes + street.poles.length + street.wires.length + street.hedges.length + street.shrubs.length + street.cars.length,
    },
  };
}
export { centroid };
