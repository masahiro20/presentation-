/**
 * 日照のステップ: 「屋根を外して室内の日なたを見る」見え方と、「日だまりへ」の視点。
 *
 * 窓から入った日は、室内の床・壁に窓の形で落ちている。けれど外からの視点では屋根と壁に隠れ、
 * 室内の視点では日の落ちる床が画面に入らないことが多く、「ガラスを日が通っている」ことが伝わらなかった。
 *  - 屋根を外す: その階を腰の高さで切った模型（輪切り）で見せる。見えなくした屋根・上の階・壁の上半分も
 *    影は落とし続ける（影だけのメッシュを重ねる）。だから床に出るのは「窓の形の日だまり」で、床全体が日なたにはならない
 *  - 日だまりへ: その時刻に日がいちばん広く落ちている部屋を探し、屋根を外してその真上寄りへ移る
 * 計算の光線（部屋の日当たり）と同じ遮る物（buildOccluder: ガラスは通す・枠は止める）で日だまりを探すので、絵と数字が食い違わない
 */
import * as THREE from 'three';
import { h, toast } from '../dom';
import type { Viewer } from '../../scene/viewer';
import { CUT_HEIGHT } from '../../scene/building';
import { pointInPolygon } from '../../core/geometry';
import { isExteriorWorks, isSeparateGarage, roomFloorOffsetMm, type Floor, type Room } from '../../core/types';
import { buildOccluder, disposeOccluder, externalReplacesBuilding, isShadedFrom, type Occluder } from '../../sun/analysis';

const MM = 0.001;

/** 影だけ落とすメッシュの材料（色も奥行きも書かない = 画面には描かれない。影の地図には描かれる）。面の向きは元の材料に合わせる */
function shadowOnlyMaterial(cache: Map<string, THREE.Material>, src: THREE.Material): THREE.Material {
  const key = `${src.side}/${src.shadowSide ?? ''}`;
  let m = cache.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: src.side });
    m.shadowSide = src.shadowSide;
    cache.set(key, m);
  }
  return m;
}

/**
 * roots の中の「影を落とすメッシュ」と同じ形の、影だけのメッシュの束を作る（形のデータは共有。複製しない）。
 * ガラスなど影を落とさないメッシュ（castShadow = false）は入らないので、窓の所だけ日が通る
 */
export function buildShadowProxy(roots: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group();
  g.name = 'sun-shadow-proxy';
  const cache = new Map<string, THREE.Material>();
  for (const root of roots) {
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.castShadow || !m.visible) return;
      const src = Array.isArray(m.material) ? m.material[0] : m.material;
      if (!src) return;
      const p = new THREE.Mesh(m.geometry, shadowOnlyMaterial(cache, src));
      p.matrixAutoUpdate = false;
      p.matrix.copy(m.matrixWorld);
      p.castShadow = true;
      p.receiveShadow = false;
      // 計算の遮る物・クリックの当たり判定には入れない
      p.userData.noShadow = true;
      p.userData.shadowOnly = true;
      p.raycast = () => {};
      g.add(p);
    });
  }
  g.updateMatrixWorld(true);
  return g;
}

function indoor(r: Room): boolean {
  return !(r.type === 'balcony' || r.type === 'porch' || r.type === 'void' || isExteriorWorks(r.type) || isSeparateGarage(r));
}

export interface SunPatch {
  room: Room;
  floor: Floor;
  /** 日だまりの中心（世界座標。床の高さ） */
  center: THREE.Vector3;
  /** 日の当たっている床の広さ（㎡のめやす） */
  area: number;
  /** 日の当たっている床の点（世界座標） */
  points: THREE.Vector3[];
}

/**
 * その時刻に日がいちばん広く落ちている部屋と、日だまりの中心。level を渡すとその階だけ。日が入らなければ null。
 * 床の少し上（5 cm）の点から太陽へ光線を飛ばす: ガラスは通り、枠・壁・屋根・周辺の建物は止める
 */
export function findSunPatch(floors: Floor[], occ: Occluder, sunDir: THREE.Vector3, level?: number | null, step = 0.25): SunPatch | null {
  if (sunDir.y <= 0.02) return null;
  let best: SunPatch | null = null;
  const o = new THREE.Vector3();
  for (const f of floors) {
    if (level != null && f.level !== level) continue;
    for (const r of f.rooms) {
      if (!indoor(r) || r.polygon.length < 3) continue;
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const p of r.polygon) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
      const y = (f.elevation + roomFloorOffsetMm(r)) * MM + 0.05;
      let sx = 0;
      let sz = 0;
      const pts: THREE.Vector3[] = [];
      for (let px = x0 * MM + step / 2; px < x1 * MM; px += step)
        for (let pz = y0 * MM + step / 2; pz < y1 * MM; pz += step) {
          if (!pointInPolygon({ x: px / MM, y: pz / MM }, r.polygon)) continue;
          if (isShadedFrom(occ, o.set(px, y, pz), sunDir)) continue;
          pts.push(new THREE.Vector3(px, y - 0.05, pz));
          sx += px;
          sz += pz;
        }
      const n = pts.length;
      const area = n * step * step;
      if (n < 3 || (best && area <= best.area)) continue;
      // 中心は、日の当たっている点のうち重心にいちばん近い点（窓が 2 つあっても、日だまりの中に置く）
      const g = new THREE.Vector3(sx / n, y - 0.05, sz / n);
      let center = pts[0];
      for (const q of pts) if (q.distanceToSquared(g) < center.distanceToSquared(g)) center = q;
      best = { room: r, floor: f, center: center.clone(), area, points: pts };
    }
  }
  return best;
}

export interface SunInside {
  /** 視点の並びの下に置く帯（屋根を外す・日だまりへ） */
  el: HTMLElement;
  /** 表示の更新のたびに呼ぶ（建物が作り直されていたら影だけのメッシュを作り直す。3DS に切り替わったら戻す） */
  sync(): void;
  dispose(): void;
}

export function createSunInside(v: Viewer): SunInside {
  let level: number | null = null;
  let proxy: THREE.Group | null = null;
  let proxyOf: THREE.Object3D | null | undefined = null;
  const floors = () => v.state?.model.floors ?? [];
  const btns = new Map<number, HTMLButtonElement>();

  const dropProxy = () => {
    if (!proxy) return;
    v.scene.remove(proxy);
    proxy = null;
    proxyOf = null;
  };
  const makeProxy = () => {
    dropProxy();
    proxy = buildShadowProxy([v.groups.building, v.groups.roof]);
    proxyOf = v.groups.building.children[0];
    v.scene.add(proxy);
  };
  const paint = () => {
    for (const [lv, b] of btns) b.classList.toggle('on', lv === level);
  };
  const off = () => {
    if (level == null) return;
    level = null;
    dropProxy();
    v.setCutaway(null);
    paint();
    v.invalidate();
  };
  const on = (lv: number, fly = true) => {
    if (externalReplacesBuilding(v)) {
      toast('取り込んだ 3D データを表示している間は、屋根を外す見え方は使えません（室内の視点のボタンか、目線の道具で室内から見られます）', 'info', 6000);
      return;
    }
    const f = floors().find((x) => x.level === lv);
    const bb = v.state?.meta.bbox;
    if (!f || !bb) return;
    level = lv;
    v.setCutaway(lv);
    makeProxy();
    paint();
    v.invalidate();
    if (!fly) return;
    // 斜め上から、その階の床が見渡せる視点
    const c = bb.getCenter(new THREE.Vector3());
    const size = bb.getSize(new THREE.Vector3());
    const R = Math.max(size.x, size.z);
    const y = f.elevation * MM;
    v.flyTo({ pos: new THREE.Vector3(c.x + R * 0.1, y + R * 1.75, c.z + R * 0.95), target: new THREE.Vector3(c.x, y + 0.2, c.z + R * 0.16), fov: 45 });
    v.invalidate();
  };

  // 日だまりへ: いまの時刻に日がいちばん広く落ちている部屋を、屋根を外して真上寄りから見る
  // （室内の目の高さからは、日だまりが家具の陰になったり画面の下に切れたりして伝わりにくいので、上から見せる）
  const toPatch = () => {
    if (externalReplacesBuilding(v)) {
      toast('取り込んだ 3D データを表示している間は使えません（室内の視点のボタンか、目線の道具で室内から見られます）', 'info', 6000);
      return;
    }
    if (v.sunDir.y <= 0.02) {
      toast('日の出前・日没後です。時刻を昼に動かしてください', 'info');
      return;
    }
    const occ = buildOccluder(v, { trees: true });
    try {
      // 屋根を外している階を先に探し、そこに日が無ければほかの階も探す
      const p = (level != null ? findSunPatch(floors(), occ, v.sunDir, level) : null) ?? findSunPatch(floors(), occ, v.sunDir);
      if (!p) {
        toast('この時刻は、室内の床に日が落ちていません（時刻・季節を変えてみてください）', 'info', 6000);
        return;
      }
      if (level !== p.floor.level) on(p.floor.level, false);
      const top = p.center.y + CUT_HEIGHT;
      v.flyTo({ pos: new THREE.Vector3(p.center.x, top + 9, p.center.z + 4.2), target: new THREE.Vector3(p.center.x, p.center.y, p.center.z + 0.9), fov: 45 });
      toast(`${p.floor.level}階 ${p.room.name}：窓から入った日が床に落ちています（およそ ${p.area < 1 ? p.area.toFixed(1) : Math.round(p.area)} ㎡）`, 'ok', 4000);
    } finally {
      disposeOccluder(occ);
    }
  };

  const multi = floors().length > 1;
  const buttons: HTMLElement[] = [h('span', { style: 'align-self:center;margin:0 4px 0 8px;font-size:12.5px;color:#6b7079' }, '室内の日なた')];
  for (const f of floors()) {
    const b = h('button', { class: 'btn', title: '屋根と上の階を見えなくして、室内の床に落ちる日なたを上から見ます（見えなくした屋根・壁も影は落とします）。もう一度押すと戻ります', onclick: () => (level === f.level ? off() : on(f.level)) }, multi ? `屋根を外す（${f.level}階）` : '屋根を外す') as HTMLButtonElement;
    btns.set(f.level, b);
    buttons.push(b);
  }
  buttons.push(h('button', { class: 'btn', title: 'いまの時刻に、窓から入った日がいちばん広く落ちている部屋を、屋根を外して上から見ます', onclick: toPatch }, '日だまりへ'));

  // 視点の並び（.view-tools）と同じ見た目で、その 1 段下に置く（横に足すと、右上の日時の札に重なる）
  const el = h('div', { class: 'view-tools', style: 'pointer-events:auto;top:62px' }, ...buttons);

  return {
    el,
    sync() {
      if (level == null) return;
      if (externalReplacesBuilding(v) || !floors().some((f) => f.level === level)) {
        off();
        return;
      }
      if (proxyOf !== v.groups.building.children[0]) makeProxy();
    },
    dispose() {
      dropProxy();
      if (level != null) v.setCutaway(null);
      level = null;
    },
  };
}
