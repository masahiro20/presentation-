/**
 * 日照のステップ: 「屋根を外して室内の日なたを見る」見え方と、「日だまりへ」の視点。
 *
 * 窓から入った日は、室内の床・壁に窓の形で落ちている。けれど外からの視点では屋根と壁に隠れ、
 * 室内の視点では日の落ちる床が画面に入らないことが多く、「ガラスを日が通っている」ことが伝わらなかった。
 *  - 屋根を外す: その階を腰の高さで切った模型（輪切り）で見せる。見えなくした屋根・上の階・壁の上半分も
 *    影は落とし続ける（影だけのメッシュを重ねる）。だから床に出るのは「窓の形の日だまり」で、床全体が日なたにはならない
 *  - 日だまりへ: その時刻に日がいちばん広く落ちている部屋を探し、屋根を外してその真上寄りへ移る
 * 計算の光線（部屋の日当たり）と同じ遮る物（buildOccluder: ガラスは通す・枠は止める）で日だまりを探すので、絵と数字が食い違わない
 *
 * 取り込んだ 3DS を表示している間（PDF の建物の代わりに 3DS が影を落とす）も同じ見え方にする:
 * 3DS の形からその階の床と屋根を見分け（externalCut.ts）、床 + CUT_HEIGHT より上を表示から外す（影は落とし続ける）。
 * 何を見分けて何を外したか・見分けられなかったことは、案内の文で出す
 */
import { floorName } from '../../core/basement';
import * as THREE from 'three';
import { h, toast } from '../dom';
import type { Viewer } from '../../scene/viewer';
import { CUT_HEIGHT } from '../../scene/building';
import { pointInPolygon } from '../../core/geometry';
import { isExteriorWorks, isSeparateGarage, roomFloorOffsetMm, type Floor, type Room } from '../../core/types';
import { buildOccluder, disposeOccluder, externalReplacesBuilding, isShadedFrom, type Occluder } from '../../sun/analysis';
import type { ExternalController } from '../externalBuilding';
import { cutMessage, planExternalCut } from '../externalCut';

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
export function findSunPatch(floors: Floor[], occ: Occluder, sunDir: THREE.Vector3, level?: number | null, step = 0.25, sampleY?: (x: number, z: number, floorY: number) => number): SunPatch | null {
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
          // 3DS は床の高さを 3DS の床の面から取る（図面の床の高さが 3DS の床の板の中・下だと、床の板に日を止められる）
          const py = sampleY ? sampleY(px, pz, y - 0.05) + 0.02 : y;
          // 3DS の床が無い所（3DS と図面の部屋がずれている所）は数えない
          if (!Number.isFinite(py)) continue;
          if (isShadedFrom(occ, o.set(px, py, pz), sunDir)) continue;
          pts.push(new THREE.Vector3(px, py - 0.05, pz));
          sx += px;
          sz += pz;
        }
      const n = pts.length;
      const area = n * step * step;
      if (n < 3 || (best && area <= best.area)) continue;
      // 中心は、日の当たっている点のうち重心にいちばん近い点（窓が 2 つあっても、日だまりの中に置く）
      const g = new THREE.Vector3(sx / n, pts[0].y, sz / n);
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

/** 表示中の 3DS の controller（PDF の建物に代わって影を落としているときだけ） */
function externalNow(v: Viewer): ExternalController | null {
  if (!externalReplacesBuilding(v)) return null;
  return (v.userData.external as ExternalController | null | undefined) ?? null;
}

export function createSunInside(v: Viewer): SunInside {
  let level: number | null = null;
  let proxy: THREE.Group | null = null;
  let proxyOf: THREE.Object3D | null | undefined = null;
  /** 3DS を切っているときの相手（null = PDF の建物を輪切りにしている） */
  let cutExt: ExternalController | null = null;
  /** 切ったときの 3DS の置き方（動かしたら切り直す） */
  let cutSig = '';
  const sigOf = (ext: ExternalController) => {
    const p = ext.ext.placement;
    return [p.baseY, p.offsetE, p.offsetN, p.headingDeg, p.unit, p.customScale, p.upAxis, p.mirror, (p.hiddenObjects ?? []).join(',')].join('|');
  };
  const floors = () => v.state?.model.floors ?? [];
  const btns = new Map<number, HTMLButtonElement>();

  const dropExternalCut = () => {
    cutExt?.setCut(v, null);
    cutExt = null;
  };
  /** 3DS をその階の腰の高さで切る。quiet = 案内を出さない（作り直しのあとの付け直し） */
  const cutExternal = (ext: ExternalController, f: Floor, quiet: boolean) => {
    const top = floors().reduce((a, x) => (x.level > a.level ? x : a), f);
    const plan = planExternalCut(ext.cutParts(), f.elevation * MM, CUT_HEIGHT, top.elevation * MM);
    cutSig = sigOf(ext);
    if (cutExt && cutExt !== ext) cutExt.setCut(v, null);
    cutExt = ext;
    ext.setCut(v, plan.cutY);
    (v.userData as Record<string, unknown>).externalCutPlan = { level: f.level, ...plan, roofParts: plan.roofParts.slice(0, 20) };
    if (!quiet) {
      const msg = cutMessage(f.level, plan, floors().length > 1);
      toast(msg.text, msg.kind, msg.kind === 'ok' ? 5000 : 9000);
    }
    return plan;
  };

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
    if (cutExt) dropExternalCut();
    else v.setCutaway(null);
    paint();
    v.invalidate();
  };
  const on = (lv: number, fly = true, quiet = false) => {
    const f = floors().find((x) => x.level === lv);
    const bb = v.state?.meta.bbox;
    if (!f || !bb) return;
    const ext = externalNow(v);
    let floorY = f.elevation * MM;
    if (ext) {
      // 3DS: PDF の輪切りは出さない（PDF の建物は隠れている）。3DS を切る。影は 3DS 自身が落とすので影だけのメッシュは要らない
      if (level != null && !cutExt) {
        dropProxy();
        v.setCutaway(null);
      }
      level = lv;
      floorY = cutExternal(ext, f, quiet).floorY;
    } else {
      if (cutExt) dropExternalCut();
      level = lv;
      v.setCutaway(lv);
      makeProxy();
    }
    paint();
    v.invalidate();
    if (!fly) return;
    // 斜め上から、その階の床が見渡せる視点（3DS は 3DS の箱。図面と大きさ・位置が少し違うことがある）
    const box = (ext ? ext.worldBox() : null) ?? bb;
    const c = (box.isEmpty() ? bb : box).getCenter(new THREE.Vector3());
    const size = (box.isEmpty() ? bb : box).getSize(new THREE.Vector3());
    const R = Math.max(size.x, size.z);
    const y = floorY;
    v.flyTo({ pos: new THREE.Vector3(c.x + R * 0.1, y + R * 1.75, c.z + R * 0.95), target: new THREE.Vector3(c.x, y + 0.2, c.z + R * 0.16), fov: 45 });
    v.invalidate();
  };

  // 日だまりへ: いまの時刻に日がいちばん広く落ちている部屋を、屋根を外して真上寄りから見る
  // （室内の目の高さからは、日だまりが家具の陰になったり画面の下に切れたりして伝わりにくいので、上から見せる）
  const toPatch = () => {
    if (v.sunDir.y <= 0.02) {
      toast('日の出前・日没後です。時刻を昼に動かしてください', 'info');
      return;
    }
    const occ = buildOccluder(v, { trees: true });
    const sy = externalNow(v)?.sampleYFactory(true) ?? null;
    try {
      // 屋根を外している階を先に探し、そこに日が無ければほかの階も探す
      const p = (level != null ? findSunPatch(floors(), occ, v.sunDir, level, 0.25, sy?.fn) : null) ?? findSunPatch(floors(), occ, v.sunDir, null, 0.25, sy?.fn);
      if (!p) {
        toast('この時刻は、室内の床に日が落ちていません（時刻・季節を変えてみてください）', 'info', 6000);
        return;
      }
      if (level !== p.floor.level) on(p.floor.level, false);
      const top = p.center.y + CUT_HEIGHT;
      v.flyTo({ pos: new THREE.Vector3(p.center.x, top + 9, p.center.z + 4.2), target: new THREE.Vector3(p.center.x, p.center.y, p.center.z + 0.9), fov: 45 });
      toast(`${floorName(p.floor.level)} ${p.room.name}：窓から入った日が床に落ちています（およそ ${p.area < 1 ? p.area.toFixed(1) : Math.round(p.area)} ㎡）`, 'ok', 4000);
    } finally {
      disposeOccluder(occ);
      sy?.dispose();
    }
  };

  const multi = floors().length > 1;
  const buttons: HTMLElement[] = [h('span', { style: 'align-self:center;margin:0 4px 0 8px;font-size:12.5px;color:#6b7079' }, '室内の日なた')];
  for (const f of floors()) {
    const b = h('button', { class: 'btn', title: '屋根と上の階を見えなくして、室内の床に落ちる日なたを上から見ます（見えなくした屋根・壁も影は落とします）。もう一度押すと戻ります', onclick: () => (level === f.level ? off() : on(f.level)) }, multi ? `屋根を外す（${floorName(f.level)}）` : '屋根を外す') as HTMLButtonElement;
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
      if (!floors().some((f) => f.level === level)) {
        off();
        return;
      }
      const ext = externalNow(v);
      // 3DS を出した・外した・別の 3DS に替えた: 同じ階のまま、いまの建物で切り直す（視点は動かさない）
      if (ext !== cutExt) {
        on(level, false, !ext);
        return;
      }
      if (ext && sigOf(ext) !== cutSig) {
        // 3DS を動かした・高さを変えた: 床を探し直して切り直す
        const f = floors().find((x) => x.level === level);
        if (f) cutExternal(ext, f, true);
        return;
      }
      if (!ext && proxyOf !== v.groups.building.children[0]) makeProxy();
    },
    dispose() {
      dropProxy();
      if (cutExt) dropExternalCut();
      else if (level != null) v.setCutaway(null);
      level = null;
    },
  };
}
