/**
 * 地下階のある建物の、地面との取り合い（外構 landscape.ts から呼ぶ。決まりは core/basement.ts）。
 *
 *  - 敷地の高低差の入力が無ければ、低い側（車の出入口の面）から奥へ上がる傾斜地の雛形を入れる。入力があれば、その地形のまま。
 *  - 地下の部屋の中には地面を張らない。地下の外壁が土を受ける（擁壁を二重に立てない）。
 *  - 外に開く所の前は掘り下げる: 車の出入口の前は敷地の縁まで（車路）、外へ出る戸の前は踊り場、窓の前はドライエリア。
 *    まわりの地面との差は、区画の縁の擁壁（コンクリート）が受ける（terrainLandscape の「区画の縁」の決まり）。
 *  - 1 階だけが載る所（地下の無い所）と玄関の前は、設計 GL の宅盤にする。
 */
import * as THREE from 'three';
import type { BuildingMeta } from './building';
import type { BasementZones, Rect } from './terrainLandscape';
import { BASEMENT_APRON_DROP_MM, basementTerrain, sideVec } from '../core/basement';
import type { SiteLevels } from '../core/types';

const MM = 0.001;
/** 1 階だけが載る所のまわりを GL にならす幅 (m) */
const PAD = 0.6;
/** 外へ出る戸の前の踊り場の奥行・窓の前のドライエリアの奥行 (m) */
const DOOR_LANDING = 1.5;
const DRY_AREA = 1.2;

export interface BasementSite {
  /** 道路の向き（図面に接道が無いとき: 車の出入口の向き）。決めないなら null */
  road: THREE.Vector3 | null;
  /** 外構に渡す敷地の高低差（入力に地形が無ければ、地下階の雛形の地形を入れたもの） */
  levels: SiteLevels;
  /** 地面の区画（敷地の四角が決まってから呼ぶ） */
  zones(min: THREE.Vector2, max: THREE.Vector2): BasementZones;
}

/** 地下階があれば、外構の作り方（道路の向き・地形・地面の区画）を返す。無ければ null（外構は今までどおり） */
export function basementSite(meta: BuildingMeta, levels: SiteLevels | undefined, hasRoad: boolean): BasementSite | null {
  const shape = meta.basement;
  if (!shape) return null;
  const hasTerrain = !!levels?.terrain?.points.length;
  const out: SiteLevels = hasTerrain ? levels! : { ...(levels ?? {}), terrain: basementTerrain(shape) };
  const low = shape.lowSide ? sideVec(shape.lowSide) : null;
  const road = !hasRoad && low ? new THREE.Vector3(low.x, 0, low.y) : null;
  const zones = (min: THREE.Vector2, max: THREE.Vector2): BasementZones => {
    const holes: Rect[] = shape.rects.map((r) => ({ x0: r.minX * MM + 0.005, z0: r.minY * MM + 0.005, x1: r.maxX * MM - 0.005, z1: r.maxY * MM - 0.005 }));
    const hole = (x: number, z: number) => holes.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
    const pads: Rect[] = shape.upperOnly.map((r) => ({ x0: r.minX * MM - PAD, z0: r.minY * MM - PAD, x1: r.maxX * MM + PAD, z1: r.maxY * MM + PAD }));
    // 玄関（1 階以上）の前: ポーチのまわりを GL に
    const ent = meta.entrance;
    if (ent && ent.level >= 1) {
      const n = ent.outward;
      const along = new THREE.Vector3(-n.z, 0, n.x);
      const pts = [-1, 1].flatMap((sa) => [0, 1.6].map((d) => ent.pos.clone().addScaledVector(along, sa * (ent.width / 2 + 0.6)).addScaledVector(n, d)));
      pads.push({ x0: Math.min(...pts.map((q) => q.x)), z0: Math.min(...pts.map((q) => q.z)), x1: Math.max(...pts.map((q) => q.x)), z1: Math.max(...pts.map((q) => q.z)) });
    }
    const cuts: BasementZones['cuts'] = [];
    for (const o of shape.open) {
      const half = (o.thickness / 2) * MM;
      const fy = o.floorMm * MM;
      const a = new THREE.Vector2(o.a.x * MM, o.a.y * MM);
      const b = new THREE.Vector2(o.b.x * MM, o.b.y * MM);
      const n = new THREE.Vector2(o.out.x, o.out.y);
      const horiz = Math.abs(n.x) >= Math.abs(n.y);
      // 奥行: 車は敷地の縁まで、戸は踊り場、窓はドライエリア
      const toEdge = horiz ? (n.x > 0 ? max.x - a.x : a.x - min.x) : n.y > 0 ? max.y - a.y : a.y - min.y;
      const depth = o.kind === 'car' ? Math.max(1, toEdge + 0.01) : o.kind === 'door' ? DOOR_LANDING : DRY_AREA;
      const margin = o.kind === 'car' ? 0.25 : 0.3;
      const y = o.kind === 'window' ? fy + Math.max(0, o.sillMm * MM - 0.3) : fy - BASEMENT_APRON_DROP_MM * MM;
      const p0 = a.clone().addScaledVector(n, half);
      const p1 = b.clone().addScaledVector(n, half + depth);
      const r: Rect = horiz
        ? { x0: Math.min(p0.x, p1.x), x1: Math.max(p0.x, p1.x), z0: Math.min(a.y, b.y) - margin, z1: Math.max(a.y, b.y) + margin }
        : { x0: Math.min(a.x, b.x) - margin, x1: Math.max(a.x, b.x) + margin, z0: Math.min(p0.y, p1.y), z1: Math.max(p0.y, p1.y) };
      cuts.push({ r, y, pave: o.kind === 'car' });
    }
    const xs = [...holes.flatMap((r) => [r.x0 - 0.005, r.x1 + 0.005]), ...cuts.flatMap((c) => [c.r.x0, c.r.x1])];
    const zs = [...holes.flatMap((r) => [r.z0 - 0.005, r.z1 + 0.005]), ...cuts.flatMap((c) => [c.r.z0, c.r.z1])];
    // 玄関が低い側に無ければ、玄関アプローチの帯（GL の通路と階段）は作らない
    const noApproach = !!low && !(ent && ent.outward.x * low.x + ent.outward.z * low.y > 0.7);
    return { pads, cuts, hole, xs, zs, noApproach };
  };
  return { road, levels: out, zones };
}
