/** 想定の街並みの割り付け（入力 → 部品の配置）。純粋な関数で、同じ入力からはいつも同じ結果になる */
import { area2, centroid, drain } from './geom';
import { planHouse, type HouseLook } from './house';
import { fieldAt, mapFields, planRidges, tintGround, type FieldMap, type Ridge } from './fields';
import { kindOf, schoolBuildings } from './kind';
import { balancePhoto, blankPhoto, pixelOf, readPhoto, readSteps, roofTone, treeSteps, type PhotoRead } from './photoRead';
import { fieldSteps, roadDist, type RoadField } from './roadField';
import { houseIndex, siteGap, streetSteps, type StreetPlan } from './street';
import { inRing, ringSigned, segDist } from './geom';
import { groundMarks, groundSteps, inStalls, type GroundPlan } from './ground';
import type { EN, Photo, TownInput } from './types';

export interface TownTree {
  e: number;
  n: number;
  y: number;
  /** 樹冠の半径・高さ (m) */
  r: number;
  h: number;
  seed: number;
  /** 幹の見える立ち木（庭のシンボルツリー） */
  stem?: boolean;
}

export interface TownPlan {
  houses: HouseLook[];
  field: RoadField | null;
  photo: PhotoRead | null;
  street: StreetPlan;
  /** 道と家の間の地面: 種類・駐車場の区画・横断歩道（場所は写真から） */
  ground: GroundPlan | null;
  /** 色かぶりを直した写真 */
  balanced: Photo | null;
  /** 木（位置と大きさは写真から。高さは推測） */
  trees: TownTree[];
  /** 農地と、うね・あぜ */
  fields: FieldMap | null;
  rows: Ridge[];
  banks: Ridge[];
  /** 出どころごとの数（画面の説明・点検に使う） */
  summary: { buildings: number; roofFromPhoto: number; roofColorFromPhoto: number; treesFromPhoto: number; stallsFromPhoto: number; crossingsFromPhoto: number; roadsMeasured: number; assumedParts: number; kinds: Record<string, number>; solarFromPhoto: number; terraces: number };
}

/** 割り付けの後で、写真から地面の一式を読む */
function* addGround(plan: TownPlan, i: TownInput): Generator<void, TownPlan> {
  if (!plan.balanced || !plan.photo) return plan;
  const wet = (i.water ?? []).filter((w) => w.length > 2);
  const keep = (p: EN) => fieldAt(plan.fields, p) > 0 || wet.some((w) => inRing(p, w));
  const g = yield* groundSteps({ photo: plan.balanced, read: plan.photo, field: plan.field, rings: i.buildings.map((b) => b.ring), site: i.site, house: i.house, radius: i.radius, light: i.light, keep });
  plan.ground = g;
  const s = plan.street;
  // 写真で区画と分かった所には、想定の塀・駐車場・植え込みを重ねない
  const free = (q: EN) => !inStalls(g.rows, q, 0.4);
  s.boxes = s.boxes.filter((b) => free(b.c));
  s.cars = s.cars.filter((c) => free(c.c));
  s.shrubs = s.shrubs.filter(free);
  s.patches = s.patches.filter((q) => q.pts.every(free) && free(centroid(q.pts)));
  s.hedges = s.hedges.filter((h) => free(h.a) && free(h.b));
  plan.trees = plan.trees.filter((t) => free(t));
  // 横断歩道の上の中央線と、その近くの決まりからの停止線は引き直す
  s.marks = s.marks.filter((m) => g.crossings.every((c) => segDist(c.c, m.a, m.b) > (m.w > 0.3 ? 9 : c.depth / 2 + 3)));
  s.marks.push(...groundMarks(g.rows, g.crossings));
  plan.summary.stallsFromPhoto = g.rows.reduce((a, r) => a + r.count, 0);
  plan.summary.crossingsFromPhoto = g.crossings.length;
  plan.summary.treesFromPhoto = plan.trees.filter((t) => !t.stem).length;
  return plan;
}

export function planTown(raw: TownInput): TownPlan {
  return drain(planSteps(raw));
}

/** 割り付けを段に分けて行う（1 秒ほどかかるので、画面では yield の所で操作と描画を通す） */
export function* planSteps(raw: TownInput): Generator<void, TownPlan> {
  const i = raw.photo ? { ...raw, photo: balancePhoto(raw.photo, raw.roads.map((r) => r.pts)) } : raw;
  yield;
  const field = i.roads.length ? yield* fieldSteps(i.roads, i.edges, i.radius, i.light ? 0.5 : 0.36) : null;
  yield;
  const photo = i.photo ? yield* readSteps(i.photo, i.buildings.map((b) => b.ring)) : null;
  // 歩行者だけの道: 白線を引かない
  const foot = new Set(i.roads.filter((r) => r.foot && !(globalThis as { __NO_townFoot?: boolean }).__NO_townFoot).map((r) => r.pts));
  if (field && foot.size) clearLines(field, foot);
  // 建て込み具合（まわり 50 m の建ぺい率）
  const D = 25;
  const built = new Map<string, number>();
  const cen = i.buildings.map((b) => centroid(b.ring));
  i.buildings.forEach((b, k) => {
    const q = `${Math.floor(cen[k].e / D)},${Math.floor(cen[k].n / D)}`;
    built.set(q, (built.get(q) ?? 0) + Math.abs(area2(b.ring)) / 2);
  });
  const dense = (c: EN) => {
    let a = 0;
    for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) a += built.get(`${Math.floor(c.e / D) + x},${Math.floor(c.n / D) + y}`) ?? 0;
    return a / (25 * D * D);
  };
  const schools = schoolBuildings(i.buildings, i.spots);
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
  yield;
  const look = (b: TownInput['buildings'][number], bi: number) => {
    const clearance = (p: EN, out: EN) => {
      for (const d of [0.2, 0.45, 0.8, 1.2, 1.7, 2.3]) if (hitRing({ e: p.e + out.e * d, n: p.n + out.n * d }, b.ring)) return d;
      return Infinity;
    };
    const roadNear = (p: EN) => (field ? roadDist(field, p) : -p.n * 0.001);
    const rc = i.photo ? roofTone(i.photo, b.ring) : null;
    const h = planHouse(b, { photo: i.photo, roofColor: rc, roadNear, clearance, light: i.light, groundY: i.groundY, kind: kindOf(b, { school: schools.has(b.id), dense: dense(cen[bi]) }), plain: Math.hypot(cen[bi].e, cen[bi].n) > (i.light ? 55 : 90) });
    // スマホなど: 遠目に分からない細かい部品（樋・室外機・幕板・庇・シャッターの箱・細い格子）を省く
    if (i.light) h.boxes = h.boxes.filter((x) => !/downpipe|aircon|band|hood|shutter/.test(x.part) && !(x.part === 'balcony' && x.lx < 0.04));
    return h;
  };
  const houses: HouseLook[] = [];
  for (const [bi, b] of i.buildings.entries()) {
    houses.push(look(b, bi));
    if (bi % 6 === 5) yield;
  }
  yield;
  const yard = (p: EN) => {
    if (!photo || !i.photo) return null;
    const q = pixelOf(i.photo, p);
    const x = Math.floor(q.x);
    const y = Math.floor(q.y);
    if (x < 0 || y < 0 || x >= photo.w || y >= photo.h) return null;
    const k = y * photo.w + x;
    return { rgb: [photo.ground[k * 3], photo.ground[k * 3 + 1], photo.ground[k * 3 + 2]] as [number, number, number], green: photo.green[k] };
  };
  const ctx = { field, houses, groundY: i.groundY, site: i.site, house: i.house, radius: i.radius, light: i.light, foot, yard };
  const street = yield* streetSteps(ctx);
  yield;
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
    for (const t of yield* treeSteps(i.photo, photo, ok, i.light ? 90 : 260)) {
      const seed = (Math.round((t.e + 500) * 10) * 73856093) ^ (Math.round((t.n + 500) * 10) * 19349663);
      // 家の近くでは、樹冠が壁にめり込まない大きさに
      const gap = Math.min(...near(t, 4).map((h) => ringSigned(t, h.ring)), siteGap(ctx, t), 9);
      const r = Math.min(t.r, Math.max(0.7, gap + 0.45));
      const k = ((seed >>> 3) % 100) / 100;
      trees.push({ e: t.e, n: t.n, y: street.level?.(t) ?? i.groundY(t.e, t.n), r, h: r < 1.1 ? 0.6 + r * 1.05 + k * 0.5 : 1.7 + r * (1.75 + k * 0.6), seed: seed >>> 0 });
    }
  }
  let fromPhoto = trees.length;
  // 庭木（推測）: 写真から読めた木と重ならない所だけ
  for (const t of street.trees) if (trees.slice(0, fromPhoto).every((q) => Math.hypot(q.e - t.e, q.n - t.n) > q.r + t.r)) trees.push({ ...t, stem: true, seed: ((Math.round((t.e + 500) * 10) * 73856093) ^ (Math.round((t.n + 500) * 10) * 19349663)) >>> 0 });
  yield;
  // 農地: 記号の場所から広げ、土の色みと、うね・あぜを足す
  const fields = mapFields(i.spots, i.radius, field, houses, i.water, (p) => siteGap(ctx, p), i.photo, photo);
  yield;
  // 農地の中の小さな濃い点は、木ではなく溝やあぜの影・草
  if (fields) for (let k = fromPhoto - 1; k >= 0; k--) if (trees[k].r < 2.4 && fieldAt(fields, trees[k])) {
    trees.splice(k, 1);
    fromPhoto--;
  }
  // 写真が無いときは、無地の地面に、農地と水面だけ色を付ける
  const plain = !i.photo && field && !(globalThis as { __NO_townBlank?: boolean }).__NO_townBlank ? blankPhoto(i.radius) : null;
  const base = photo ?? (plain ? readPhoto(plain, []) : null);
  if (base) tintGround((i.photo ?? plain)!, base, fields, i.water, field);
  yield;
  const ridges = planRidges(fields, field, i.photo, photo, i.light ? 45 : i.radius, i.groundY);
  const boxes = houses.reduce((a, h) => a + h.boxes.length, 0) + street.boxes.length;
  const plan: TownPlan = {
    houses,
    field,
    photo: base,
    street,
    ground: null,
    balanced: i.photo,
    trees,
    fields,
    rows: ridges.rows,
    banks: ridges.banks,
    summary: {
      buildings: houses.length,
      roofFromPhoto: houses.filter((h) => h.prov.roofKind === 'photo').length,
      roofColorFromPhoto: houses.filter((h) => h.prov.roofColor === 'photo').length,
      treesFromPhoto: fromPhoto,
      stallsFromPhoto: 0,
      crossingsFromPhoto: 0,
      roadsMeasured: field ? field.roads.filter((r) => r.measured).length : 0,
      assumedParts: boxes + street.poles.length + street.wires.length + street.hedges.length + street.shrubs.length + street.cars.length + street.patches.length + ridges.rows.length + ridges.banks.length + (trees.length - fromPhoto),
      kinds: houses.reduce<Record<string, number>>((a, h) => ({ ...a, [h.cls]: (a[h.cls] ?? 0) + 1 }), {}),
      solarFromPhoto: houses.filter((h) => h.solar).length,
      terraces: new Set(street.boxes.filter((b) => b.part === 'retain').map((b) => `${b.y.toFixed(2)},${b.ly.toFixed(2)}`)).size,
    },
  };
  yield;
  return yield* addGround(plan, i);
}
/** 歩行者だけの道の上の白線を消す（車の道と重なる所は残す） */
function clearLines(f: RoadField, foot: Set<EN[]>) {
  const cars = f.roads.filter((r) => !foot.has(r.pts));
  for (const r of f.roads) {
    if (!foot.has(r.pts)) continue;
    const w = Math.max(r.left, r.right) + 0.6;
    for (let i = 0; i + 1 < r.pts.length; i++) {
      const [a, b] = [r.pts[i], r.pts[i + 1]];
      const px = (v: number) => Math.min(f.n - 1, Math.max(0, Math.floor((v + f.half) / f.cell)));
      for (let y = px(Math.min(a.n, b.n) - w); y <= px(Math.max(a.n, b.n) + w); y++)
        for (let x = px(Math.min(a.e, b.e) - w); x <= px(Math.max(a.e, b.e) + w); x++) {
          const k = y * f.n + x;
          if (!f.lines[k] && !f.walk[k]) continue;
          const p = { e: (x + 0.5) * f.cell - f.half, n: (y + 0.5) * f.cell - f.half };
          if (segDist(p, a, b) > w) continue;
          if (cars.some((c) => c.pts.some((q, j) => j + 1 < c.pts.length && segDist(p, q, c.pts[j + 1]) < c.width / 2 + 0.2))) continue;
          f.lines[k] = 0;
          f.walk[k] = 0;
        }
    }
  }
}
export { centroid, fieldAt };
