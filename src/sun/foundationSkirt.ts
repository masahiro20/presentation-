/**
 * 建物の足元の土台（基礎・擁壁の立ち上がり）: 坂の土地で、建物の底（baseY）より地面が低い所に、外周に沿って地面まで壁を下ろす。
 * 日照の周辺建物・想定の家・計画の建物（日照だけの画面）が、坂の下側で宙に浮いて見えないようにする（土台が見える）。
 * 地面が底より高い所（坂の上側）は何も作らない（建物が地面に埋まる＝切り土）
 */
import * as THREE from 'three';

export interface SkirtOptions {
  /** 外周に沿って地面を測る間隔 (m) */
  step?: number;
  /** 地面より下へ潜らせる深さ (m)（地形の格子の粗さで隙間が見えないように） */
  sink?: number;
  /** 底と地面の差がこれ未満の区間は作らない (m) */
  minGap?: number;
}

/**
 * 土台の形（ワールド座標の三角形。法線は外向き）。ring はワールドの x・z の外周（向きはどちらでもよい）。
 * groundAt はワールドの x・z の地面の高さ。作るものが無ければ null
 */
export function skirtGeometry(ring: { x: number; z: number }[], topY: number, groundAt: (x: number, z: number) => number, opts: SkirtOptions = {}): THREE.BufferGeometry | null {
  const step = opts.step ?? 1;
  const sink = opts.sink ?? 0.25;
  const minGap = opts.minGap ?? 0.08;
  const n = ring.length;
  if (n < 3 || !Number.isFinite(topY)) return null;
  // 向き（x・z の符号付き面積）で外向きを決める
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    area += a.x * b.z - b.x * a.z;
  }
  const sgn = area >= 0 ? 1 : -1;
  const pos: number[] = [];
  const nor: number[] = [];
  const push = (x: number, y: number, z: number, nx: number, nz: number) => {
    pos.push(x, y, z);
    nor.push(nx, 0, nz);
  };
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    // 外向きの法線（x・z 平面で辺に直角）
    const nx = (sgn * dz) / len;
    const nz = (-sgn * dx) / len;
    const cnt = Math.max(1, Math.ceil(len / step));
    let prev: { x: number; z: number; y: number; gap: number } | null = null;
    for (let k = 0; k <= cnt; k++) {
      const t = k / cnt;
      const x = a.x + dx * t;
      const z = a.z + dz * t;
      const g = groundAt(x + nx * 0.05, z + nz * 0.05);
      const y = Number.isFinite(g) ? Math.min(topY, g - sink) : topY;
      // 底と地面の差（潜らせる前）。差がある区間だけ作る（平らな地面では何も作らない）
      const gap = Number.isFinite(g) ? topY - g : 0;
      const cur = { x, z, y, gap };
      if (prev && (prev.gap > minGap || cur.gap > minGap)) {
        // 外から見て反時計回り: 下の 2 点 → 上の 2 点
        const p0 = prev;
        const p1 = cur;
        const tri = (q: { x: number; y: number; z: number }[]) => q.forEach((v) => push(v.x, v.y, v.z, nx, nz));
        const A = { x: p0.x, y: p0.y, z: p0.z };
        const B = { x: p1.x, y: p1.y, z: p1.z };
        const C = { x: p1.x, y: topY, z: p1.z };
        const D = { x: p0.x, y: topY, z: p0.z };
        // 法線が外向きになるよう並びを決める
        const e1 = { x: B.x - A.x, y: B.y - A.y, z: B.z - A.z };
        const e2 = { x: C.x - A.x, y: C.y - A.y, z: C.z - A.z };
        const cx = e1.y * e2.z - e1.z * e2.y;
        const cz = e1.x * e2.y - e1.y * e2.x;
        if (cx * nx + cz * nz >= 0) {
          tri([A, B, C]);
          tri([A, C, D]);
        } else {
          tri([A, C, B]);
          tri([A, D, C]);
        }
      }
      prev = cur;
    }
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

let sharedMat: THREE.MeshStandardMaterial | null = null;
/** 土台の色（打放しのコンクリートと擁壁の中間の灰色） */
export function skirtMaterial(): THREE.MeshStandardMaterial {
  return (sharedMat ??= new THREE.MeshStandardMaterial({ color: '#a8a39a', roughness: 0.95, side: THREE.DoubleSide }));
}

/** 土台のメッシュ（無ければ null）。userData.foundationSkirt = true */
export function skirtMesh(ring: { x: number; z: number }[], topY: number, groundAt: (x: number, z: number) => number, opts?: SkirtOptions): THREE.Mesh | null {
  const geo = skirtGeometry(ring, topY, groundAt, opts);
  if (!geo) return null;
  const m = new THREE.Mesh(geo, skirtMaterial());
  m.castShadow = true;
  m.receiveShadow = true;
  m.name = '土台';
  m.userData.foundationSkirt = true;
  return m;
}
