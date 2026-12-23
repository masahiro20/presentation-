/**
 * 内観のカット選び（shots.ts・shotFrame.ts）に渡す光線を、3D の部品から作る。
 * 当たった物の材質（床・壁・天井・階段・家具の種類）も返せるように、メッシュ 1 つを 1 区分として焼き込む
 * （区分の名前 = 「b:材質キー」建物、「f:材質キー」家具）。
 * 画面（viewer.ts）と、合成の家で本番と同じ道を確かめるテストの両方が使う
 */
import * as THREE from 'three';
import { buildOccluderFrom, type OccluderPart } from '../sun/analysis';
import type { RayFn } from './shotFrame';

/**
 * root の下のメッシュを、材質キーごとの区分として並べる（prefix = 'b' 建物・屋根、'f' 家具）。
 * 後から届く実物モデル（椅子）は入れない: 届く前に選んだときと後に選んだときで、同じ家の絵が変わらないようにする
 * （椅子が縁にのぞく絵は、選んだあとに shots.ts の clearOfChair でよける）。__NO_LATE_MODEL_SKIP で、届いた椅子も入れる（以前のまま）
 */
export function shotRayParts(root: THREE.Object3D, prefix: string): OccluderPart[] {
  const parts: OccluderPart[] = [];
  const walk = (o: THREE.Object3D) => {
    if (o.userData.model && !(globalThis as { __NO_LATE_MODEL_SKIP?: boolean }).__NO_LATE_MODEL_SKIP) return;
    if ((o as THREE.Mesh).isMesh) parts.push({ root: o, kind: `${prefix}:${(o.userData.matKey as string | undefined) ?? o.name ?? ''}` });
    o.children.forEach(walk);
  };
  walk(root);
  return parts;
}

/** 区分付きの光線。使い終わったら dispose で焼き込んだ形を捨てる */
export function keyedRay(parts: OccluderPart[]): { ray: RayFn; dispose: () => void } {
  const occ = buildOccluderFrom(parts, (m, part) => m === part.root, { ancestors: false });
  const index = occ.mesh.geometry.index;
  const ranges = occ.ranges;
  const keyOf = (faceIndex: number): string => {
    const orig = index ? Math.floor(index.getX(faceIndex * 3) / 3) : faceIndex;
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (orig >= ranges[mid].end) lo = mid + 1;
      else hi = mid;
    }
    return ranges[lo]?.kind ?? '';
  };
  const ray = new THREE.Ray();
  // far より先は探さない（目の前がふさがっているかを見るだけの短い光線は、近くの面だけ調べて済む）
  const cast = (o: THREE.Vector3, d: THREE.Vector3, far: number) => {
    ray.origin.copy(o);
    ray.direction.copy(d);
    return occ.bvh.raycastFirst(ray, THREE.DoubleSide, 0, far);
  };
  const fn: RayFn = (o, d, far) => {
    const hit = cast(o, d, far);
    return hit ? Math.min(far, hit.distance) : far;
  };
  fn.hit = (o, d, far) => {
    const hit = cast(o, d, far);
    return hit && hit.distance < far ? { dist: hit.distance, key: keyOf(hit.faceIndex ?? 0) } : { dist: far, key: '' };
  };
  return { ray: fn, dispose: () => occ.mesh.geometry.dispose() };
}
