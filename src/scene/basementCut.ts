/**
 * 地下階のある建物の、輪切り・断面での地面の見せ方（viewer.ts の setCut から呼ぶ。地下が無ければ何もしない）。
 *
 *  - 地面・擁壁・植栽も、建物と同じ面で切る（切らないと、地下の部屋が手前の地面に隠れる）。
 *  - 切り口には土の色の面を張る（地面は薄い 1 枚の面なので、切っただけでは中が空に見える）。
 *    輪切り: 切る高さより高い地面の範囲に、水平の土の面。断面: 切断面の上に、地面の線から下を土の面で埋める。
 *  - 地下の部屋の中（外壁の外面まで）には土を張らない。断面では、地下の床の下だけ土にする。
 */
import * as THREE from 'three';
import type { BasementShape } from '../core/basement';
import { MeshBuilder } from './meshBuilder';

const MM = 0.001;
/** 土の面を張る範囲: 敷地の四角からの外側の余白 (m) */
const MARGIN = 10;
/** 断面の土の面の下端: 地下の床から下 (m) */
const SOIL_BELOW = 3;
/** 地下の床の下、土までの厚み（床の仕上げ・スラブぶん） (m) */
const SLAB = 0.3;
const SOIL_KEY = 'cut.soil';
/** 断面で、地下の床の下に見せるコンクリートの床版の色 */
const SLAB_KEY = 'ext.basement';
const SOIL_NAME = 'cut-soil';
/** 外構の庭木のまとまりの名前（viewer.ts が付ける） */
const TREES_NAME = 'trees';

/** 切る面: 水平（この高さより上を取り除く）か、鉛直（n の向きの側を取り除く。d = 面上の点·n） */
export type GroundCut = { y: number } | { nx: number; nz: number; d: number };

export interface GroundCutSite {
  min: THREE.Vector2;
  max: THREE.Vector2;
  groundAt?: (x: number, z: number) => number;
}

/** 土の切り口の面を作る（mb に 'cut.soil' の面を足す） */
export function buildSoilCut(mb: MeshBuilder, cut: GroundCut, shape: BasementShape, site: GroundCutSite): void {
  const g = site.groundAt;
  if (!g) return;
  const holes = shape.rects.map((r) => ({ x0: r.minX * MM, z0: r.minY * MM, x1: r.maxX * MM, z1: r.maxY * MM }));
  const inHole = (x: number, z: number) => holes.some((r) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1);
  const x0 = site.min.x - MARGIN;
  const x1 = site.max.x + MARGIN;
  const z0 = site.min.y - MARGIN;
  const z1 = site.max.y + MARGIN;
  const floorY = shape.floorMm * MM;
  if ('y' in cut) {
    // 輪切り: 切る高さより高い地面の範囲（三角形ごとに、高さが切る高さを越える部分だけ）
    const Y = cut.y;
    const lines = (a: number, b: number, extra: number[]) => {
      const out: number[] = [];
      const n = Math.max(1, Math.ceil((b - a) / 0.25));
      for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
      for (const e of extra) if (e > a && e < b) out.push(e);
      return out.sort((p, q) => p - q).filter((v, i, arr) => i === 0 || v - arr[i - 1] > 1e-4);
    };
    const xs = lines(x0, x1, holes.flatMap((r) => [r.x0, r.x1]));
    const zs = lines(z0, z1, holes.flatMap((r) => [r.z0, r.z1]));
    const up = new THREE.Vector3(0, 1, 0);
    const ux = new THREE.Vector3(1, 0, 0);
    const uz = new THREE.Vector3(0, 0, 1);
    type P = { x: number; z: number; h: number };
    const emit = (poly: P[]) => {
      for (let i = 1; i + 1 < poly.length; i++) {
        const [a, b, c] = [poly[0], poly[i], poly[i + 1]].map((p) => new THREE.Vector3(p.x, Y - 0.002, p.z));
        // 上向きの面になる順に並べる
        const nrm = b.clone().sub(a).cross(c.clone().sub(a));
        if (nrm.y >= 0) mb.tri(SOIL_KEY, a, b, c, ux, uz, up);
        else mb.tri(SOIL_KEY, a, c, b, ux, uz, up);
      }
    };
    const clipTri = (t: P[]) => {
      // 高さ h > Y の側を残す（辺の上で線形に補間）
      const out: P[] = [];
      for (let i = 0; i < 3; i++) {
        const a = t[i];
        const b = t[(i + 1) % 3];
        const ia = a.h > Y;
        const ib = b.h > Y;
        if (ia) out.push(a);
        if (ia !== ib) {
          const k = (Y - a.h) / (b.h - a.h);
          out.push({ x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, h: Y });
        }
      }
      if (out.length >= 3) emit(out);
    };
    const H = xs.map((x) => zs.map((z) => g(x, z)));
    for (let i = 0; i + 1 < xs.length; i++) {
      for (let j = 0; j + 1 < zs.length; j++) {
        if (inHole((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2)) continue;
        const p00 = { x: xs[i], z: zs[j], h: H[i][j] };
        const p10 = { x: xs[i + 1], z: zs[j], h: H[i + 1][j] };
        const p11 = { x: xs[i + 1], z: zs[j + 1], h: H[i + 1][j + 1] };
        const p01 = { x: xs[i], z: zs[j + 1], h: H[i][j + 1] };
        if (Math.max(p00.h, p10.h, p11.h, p01.h) <= Y) continue;
        clipTri([p00, p10, p11]);
        clipTri([p00, p11, p01]);
      }
    }
    return;
  }
  // 断面: 切断面の上の線（敷地の四角を横切る範囲）に沿って、地面の線から下を土の面にする
  const l = Math.hypot(cut.nx, cut.nz) || 1;
  const n = new THREE.Vector3(cut.nx / l, 0, cut.nz / l);
  const t = new THREE.Vector3(-n.z, 0, n.x);
  const o = n.clone().multiplyScalar(cut.d / l);
  // 線 o + t·s が四角 [x0,x1]×[z0,z1] の中にある s の範囲
  let s0 = -Infinity;
  let s1 = Infinity;
  for (const [p, d, a, b] of [[o.x, t.x, x0, x1], [o.z, t.z, z0, z1]] as const) {
    if (Math.abs(d) < 1e-9) {
      if (p < a || p > b) return;
      continue;
    }
    const u0 = (a - p) / d;
    const u1 = (b - p) / d;
    s0 = Math.max(s0, Math.min(u0, u1));
    s1 = Math.min(s1, Math.max(u0, u1));
  }
  if (!(s1 > s0) || !Number.isFinite(s0) || !Number.isFinite(s1)) return;
  // 残る側へ少し寄せる（建物の切り口の面と重ならないように）
  const back = n.clone().multiplyScalar(-0.004);
  const at = (s: number) => o.clone().addScaledVector(t, s);
  // 地面の線のすぐ内側（残る側）の高さで見る。切断面がちょうど区画の縁に乗っても、残る側の地面と合う
  const top = (s: number) => {
    const p = at(s);
    const q = p.clone().addScaledVector(n, -0.03);
    return inHole(q.x, q.z) ? floorY - SLAB : g(q.x, q.z);
  };
  const step = 0.1;
  const cnt = Math.max(1, Math.ceil((s1 - s0) / step));
  const ss: number[] = [];
  for (let i = 0; i <= cnt; i++) ss.push(s0 + ((s1 - s0) * i) / cnt);
  // 地下の外壁の外面（穴の縁）でも区切る（土の面が壁の中へ斜めに入らないように）
  for (const r of holes) {
    for (const [p, d, vals] of [[o.x, t.x, [r.x0, r.x1]], [o.z, t.z, [r.z0, r.z1]]] as const) {
      if (Math.abs(d) < 1e-9) continue;
      for (const v of vals) {
        const s = (v - p) / d;
        if (s > s0 && s < s1) ss.push(s - 1e-3, s + 1e-3);
      }
    }
  }
  ss.sort((a, b) => a - b);
  let low = floorY - SOIL_BELOW;
  const tops = ss.map(top);
  for (const h of tops) low = Math.min(low, h - 0.6);
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i + 1 < ss.length; i++) {
    if (ss[i + 1] - ss[i] < 1e-6) continue;
    const a = at(ss[i]).add(back);
    const b = at(ss[i + 1]).add(back);
    const p0 = a.clone().setY(low);
    const p1 = b.clone().setY(low);
    const p2 = b.clone().setY(tops[i + 1]);
    const p3 = a.clone().setY(tops[i]);
    // 取り除いた側（カメラ側 = +n）を向く面
    for (const [a0, a1, a2] of [[p0, p2, p1], [p0, p3, p2], [p0, p1, p2], [p0, p2, p3]]) mb.tri(SOIL_KEY, a0, a1, a2, t, up, n);
    // 地下の部屋の下: 床のすぐ下から土までを、コンクリートの床版の帯で埋める（床と土の間が空に抜けない）
    const mid = at((ss[i] + ss[i + 1]) / 2).addScaledVector(n, -0.03);
    if (inHole(mid.x, mid.z)) {
      const q0 = a.clone().setY(floorY - SLAB);
      const q1 = b.clone().setY(floorY - SLAB);
      const q2 = b.clone().setY(floorY - 0.012);
      const q3 = a.clone().setY(floorY - 0.012);
      for (const [a0, a1, a2] of [[q0, q2, q1], [q0, q3, q2], [q0, q1, q2], [q0, q2, q3]]) mb.tri(SLAB_KEY, a0, a1, a2, t, up, n);
    }
  }
}

/**
 * 外構（地面・擁壁・植栽）を切る面で切り、切り口の土の面を足す。cut が null なら元に戻す。
 * 外構の材料はほかの所でも使うので、複製にクリップ面を付けて差し替える（戻すときに複製を捨てる）
 */
export function cutGround(group: THREE.Object3D, renderer: THREE.WebGLRenderer, cut: GroundCut | null, shape: BasementShape | null | undefined, site: GroundCutSite | undefined, resolve: (key: string) => THREE.Material): void {
  // 元に戻す
  const old = group.getObjectByName(SOIL_NAME);
  if (old) {
    old.removeFromParent();
    old.traverse((c) => (c as THREE.Mesh).geometry?.dispose());
  }
  const clones = new Set<THREE.Material>();
  group.traverse((c) => {
    const m = c as THREE.Mesh;
    const orig = m.userData.uncutMaterial as THREE.Material | THREE.Material[] | undefined;
    if (!orig) return;
    for (const x of Array.isArray(m.material) ? m.material : [m.material]) clones.add(x);
    m.material = orig;
    delete m.userData.uncutMaterial;
  });
  for (const x of clones) x.dispose();
  for (const c of group.children) {
    if (c.userData.cutHidden) {
      c.visible = true;
      delete c.userData.cutHidden;
    }
  }
  if (!cut || !shape || !site?.groundAt) {
    if (clones.size) renderer.localClippingEnabled = false;
    return;
  }
  // 残す側が正になる面
  const plane = 'y' in cut ? new THREE.Plane(new THREE.Vector3(0, -1, 0), cut.y) : (() => {
    const l = Math.hypot(cut.nx, cut.nz) || 1;
    return new THREE.Plane(new THREE.Vector3(-cut.nx / l, 0, -cut.nz / l), cut.d / l);
  })();
  const made = new Map<THREE.Material, THREE.Material>();
  const clipped = (src: THREE.Material) => {
    let c = made.get(src);
    if (!c) {
      c = src.clone();
      c.clippingPlanes = [plane];
      c.clipShadows = true;
      made.set(src, c);
    }
    return c;
  };
  group.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!(m.isMesh || (c as THREE.Sprite).isSprite || (c as THREE.Line).isLine) || !m.material) return;
    m.userData.uncutMaterial = m.material;
    m.material = Array.isArray(m.material) ? m.material.map(clipped) : clipped(m.material);
  });
  renderer.localClippingEnabled = true;
  // 庭木は隠す（切ると幹だけが土の面から突き出し、輪郭の線が土の面に透けて見える）
  for (const c of group.children) {
    if (c.name === TREES_NAME && c.visible) {
      c.visible = false;
      c.userData.cutHidden = true;
    }
  }
  const mb = new MeshBuilder();
  buildSoilCut(mb, cut, shape, site);
  if (!mb.isEmpty()) {
    const soil = mb.build(resolve, { name: SOIL_NAME, castShadow: false });
    soil.name = SOIL_NAME;
    group.add(soil);
  }
}
