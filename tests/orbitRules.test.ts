/**
 * 3D の動かし方の決まり（どこを軸に回るか・回しすぎない歯止め・寄り引きの範囲）。
 * 合成の家（10m × 8m × 高さ 6m、敷地 16m × 14m）で、決まりの計算と、OrbitControls と組み合わせた 1 コマごとの動きを確かめる。
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ORBIT_RULES,
  OrbitGuide,
  allowedMove,
  backLift,
  boxInView,
  centerOn,
  choosePivot,
  fitView,
  groundLookStop,
  homePivot,
  keepLevel,
  maxDownAt,
  maxPolarAboveGround,
  orbitPolar,
  passLanding,
  pivotShift,
  pointInView,
  pullBack,
  scopeFor,
  stayOutside,
  wheelMove,
  zoomAim,
  type OrbitEnv,
} from '../src/scene/orbitRules';

const DEG = Math.PI / 180;
const house = () => new THREE.Box3(new THREE.Vector3(-5, 0, -4), new THREE.Vector3(5, 6, 4));
const lot = { min: new THREE.Vector2(-8, -7), max: new THREE.Vector2(8, 7) };
const scope = () => scopeFor(house(), lot);

function rig(pos: THREE.Vector3, target: THREE.Vector3, env: Partial<OrbitEnv> = {}) {
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 2000);
  camera.position.copy(pos);
  camera.lookAt(target);
  const controls = new OrbitControls(camera, null);
  controls.target.copy(target);
  controls.enableDamping = false;
  controls.update();
  const guide = new OrbitGuide(camera, controls, { scope, groundY: () => 0, ...env });
  // OrbitControls の中の回転・移動（マウスのドラッグが呼ぶもの）を直接呼んで、1 コマ進める
  const c = controls as unknown as { _rotateLeft(a: number): void; _rotateUp(a: number): void; _panOffset: THREE.Vector3 };
  const frame = (yaw: number, pitch: number, pan?: THREE.Vector3) => {
    guide.beforeUpdate();
    // ドラッグ右 = _rotateLeft(+)、ドラッグ上（カメラが下がって見上げる向き）= _rotateUp(-)
    if (yaw) c._rotateLeft(yaw);
    if (pitch) c._rotateUp(-pitch);
    if (pan) c._panOffset.add(pan);
    return guide.afterUpdate(controls.update());
  };
  return { camera, controls, guide, frame };
}

/** world の点が画面のどこに写るか（-1〜1） */
function ndc(camera: THREE.PerspectiveCamera, p: THREE.Vector3) {
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return p.clone().project(camera);
}

describe('軸の選び方', () => {
  it('家・敷地の上の点を押したら、その点が軸になる', () => {
    const hit = new THREE.Vector3(5, 3, 1); // 外壁の上
    const p = choosePivot(hit, scope());
    expect(p.home).toBe(false);
    expect(p.point.distanceTo(hit)).toBe(0);
    // 敷地の地面・前の道路の際（敷地から 4m まで）も軸にできる
    expect(choosePivot(new THREE.Vector3(7, 0, 6), scope()).home).toBe(false);
    expect(choosePivot(new THREE.Vector3(0, 0, 10.5), scope()).home).toBe(false);
  });
  it('空・遠くの地面を押したら、家のまん中（高さも家のまん中）が軸になる', () => {
    const c = homePivot(scope());
    expect(c.toArray()).toEqual([0, 3, 0]);
    expect(choosePivot(null, scope()).point.toArray()).toEqual([0, 3, 0]);
    const far = choosePivot(new THREE.Vector3(120, 0, -200), scope());
    expect(far.home).toBe(true);
    expect(far.point.toArray()).toEqual([0, 3, 0]);
  });
  it('家を眺めているとき、家よりずっと手前の地面（足元の道路・庭先）を押したら、家のまん中が軸になる', () => {
    // 家の正面 8m に立ち、足元 2.6m の地面を押す
    const cam = new THREE.Vector3(0, 1.6, 12);
    const foot = new THREE.Vector3(0, 0, 10);
    expect(choosePivot(foot, scope(), { pos: cam, houseInView: true }).home).toBe(true);
    // 家を見ていない（庭を眺めている）ときは、押した地面が軸
    expect(choosePivot(foot, scope(), { pos: cam, houseInView: false }).home).toBe(false);
    // 家の近くの地面（カメラから家までの半分より先）は、その点が軸
    expect(choosePivot(new THREE.Vector3(0, 0, 6), scope(), { pos: cam, houseInView: true }).home).toBe(false);
    // 家の壁を押したときは、どれだけ近くても壁が軸
    expect(choosePivot(new THREE.Vector3(0, 2, 4), scope(), { pos: new THREE.Vector3(0, 1.6, 4.8), houseInView: true }).home).toBe(false);
    // もう家のすぐそば（2m 以内）にいるときは、足元の地面も軸にできる
    expect(choosePivot(new THREE.Vector3(1, 0, 5), scope(), { pos: new THREE.Vector3(0.5, 1.6, 5.5), houseInView: true }).home).toBe(false);
  });
  it('周辺まで見る画面（日照）では、まわりの家・道路も軸にできる', () => {
    const wide = scopeFor(house(), lot, true);
    expect(choosePivot(new THREE.Vector3(60, 0, -40), wide).home).toBe(false);
    expect(choosePivot(new THREE.Vector3(400, 0, 0), wide).home).toBe(true);
    expect(wide.maxDistance).toBeGreaterThan(scope().maxDistance * 2);
  });
});

describe('上下に回せる範囲', () => {
  it('軸が地面にあるとき、見上げはカメラが地面すれすれに着く角度まで', () => {
    const pos = new THREE.Vector3(0, 5, 10);
    const pivot = new THREE.Vector3(0, 0, 0);
    const polar = orbitPolar(pos, pivot);
    const max = maxPolarAboveGround(pos, new THREE.Vector3(1, 0, 0), polar, pivot, 0.25);
    // 着いたときのカメラの高さ = 0.25m
    const r = pos.distanceTo(pivot);
    expect(Math.cos(max) * r).toBeCloseTo(0.25, 3);
    expect(max).toBeLessThan(90 * DEG);
  });
  it('軸が高い所（軒）にあるとき、カメラは地面に着くまで下がって見上げる', () => {
    const pos = new THREE.Vector3(0, 8, 14);
    const pivot = new THREE.Vector3(0, 6, 4);
    const polar = orbitPolar(pos, pivot);
    const max = maxPolarAboveGround(pos, new THREE.Vector3(1, 0, 0), polar, pivot, 0.25, Math.PI);
    expect(max).toBeGreaterThan(90 * DEG);
    const r = pos.distanceTo(pivot);
    expect(pivot.y + Math.cos(max) * r).toBeCloseTo(0.25, 3);
    // 決まりの上限（視線が水平より 25° 上まで）を付けると、地面に着く前にそこで止まる
    expect(maxPolarAboveGround(pos, new THREE.Vector3(1, 0, 0), polar, pivot, 0.25) / DEG).toBeCloseTo(115, 6);
  });
  it('壁の近くで、高い所（軒）を軸に上へ回し続けても、視線は水平より 25° 上まで（空と軒先だけの絵にならない）', () => {
    // 壁（z = 4）の 1.2m 手前・高さ 4m から、軒（高さ 6m）を押して上へ回す。軸が高く近いので、カメラは地面に着かない
    const { camera, guide, frame } = rig(new THREE.Vector3(0, 4, 5.2), new THREE.Vector3(0, 4.5, 4));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 6, 4));
    for (let i = 0; i < 200; i++) frame(0, 0.03);
    const pitch = Math.asin(camera.getWorldDirection(new THREE.Vector3()).y) / DEG;
    expect(pitch).toBeGreaterThan(18);
    expect(pitch).toBeLessThan(25.01);
    expect(camera.position.y).toBeGreaterThan(ORBIT_RULES.groundClearance);
  });
  it('輪切り模型は、上からのぞき込む角度まで（横から・下からは見ない）', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(0, 14, 18), new THREE.Vector3(0, 1, 0), { maxPolar: () => ORBIT_RULES.maxPolarModel });
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 1, 0));
    for (let i = 0; i < 100; i++) frame(0, 0.03);
    // 水平より 28° 以上見下ろす（床と家具が見える角度）
    expect(orbitPolar(camera.position, controls.target) / DEG).toBeCloseTo(62, 1);
    expect(camera.position.y).toBeGreaterThan(8);
  });
  it('すでに地面の高さにいるとき・回る円が地面に届かないとき', () => {
    const pivot = new THREE.Vector3(0, 0, 0);
    const low = new THREE.Vector3(0, 0.25, 10);
    const p = orbitPolar(low, pivot);
    expect(maxPolarAboveGround(low, new THREE.Vector3(1, 0, 0), p, pivot, 0.25)).toBe(p);
    // 軒の 2m 手前から軒を軸に: 円（半径 2m）は地面に届かないので、見上げの上限（165°）まで
    const eave = new THREE.Vector3(0, 6, 4);
    const near = new THREE.Vector3(0, 6, 6);
    expect(maxPolarAboveGround(near, new THREE.Vector3(1, 0, 0), 90 * DEG, eave, 0.25)).toBeCloseTo(ORBIT_RULES.maxPolar, 6);
  });
});

describe('軸のまわりに回す（OrbitControls と組み合わせて）', () => {
  it('install: OrbitControls が自分で呼ぶ update()（マウスが動くたび）でも、押した点は画面の同じ場所に留まる', () => {
    const { camera, controls, guide } = rig(new THREE.Vector3(14, 5, 12), new THREE.Vector3(0, 2, 0));
    guide.install();
    const c = controls as unknown as { _rotateLeft(a: number): void; _rotateUp(a: number): void };
    const hit = new THREE.Vector3(5, 4, 3);
    guide.gestureStart();
    expect(guide.beginRotate(hit)).toBe('pivot');
    const before = ndc(camera, hit);
    for (let i = 0; i < 20; i++) {
      c._rotateLeft(0.04);
      c._rotateUp(0.01);
      // OrbitControls の中からの呼び出しと同じ: 包んだ update() だけを呼ぶ
      expect(controls.update()).toBe(true);
      const now = ndc(camera, hit);
      expect(Math.abs(now.x - before.x)).toBeLessThan(1e-3);
      expect(Math.abs(now.y - before.y)).toBeLessThan(1e-3);
    }
    // 動かないコマは false（包んだ update の返り値は「実際に動いたか」）
    expect(controls.update()).toBe(false);
  });
  it('押した点は、回している間ずっと画面の同じ場所に留まる', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(14, 7, 18), new THREE.Vector3(0, 2, 0));
    const hit = new THREE.Vector3(5, 4, 4); // 家の角（画面のまん中ではない）
    const before = ndc(camera, hit);
    guide.gestureStart();
    expect(guide.beginRotate(hit)).toBe('pivot');
    for (let i = 0; i < 40; i++) frame(0.02, 0.004);
    const after = ndc(camera, hit);
    expect(after.x).toBeCloseTo(before.x, 4);
    expect(after.y).toBeCloseTo(before.y, 4);
    expect(guide.rotating).toBe(true);
    // 軸からの距離も変わらない（寄ったり離れたりしない）
    expect(camera.position.distanceTo(hit)).toBeCloseTo(new THREE.Vector3(14, 7, 18).distanceTo(hit), 4);
  });
  it('pivotShift: 視線の先を中心にした回転を、軸を中心にした回転に直す', () => {
    const q0 = new THREE.Quaternion();
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5);
    const target = new THREE.Vector3(0, 0, -10);
    expect(pivotShift(target, target, q0, q1).length()).toBeCloseTo(0, 9);
    // 軸がカメラの位置なら、カメラは動かない（その場で見回す）
    const cam0 = new THREE.Vector3(0, 0, 0);
    const cam1 = target.clone().add(cam0.clone().sub(target).applyQuaternion(q1));
    expect(cam1.add(pivotShift(cam0, target, q0, q1)).length()).toBeCloseTo(0, 9);
  });
  it('上へ回し続けても、カメラは地面より下へ行かず、見上げすぎない', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(3, 0, 5)); // 庭の地面
    for (let i = 0; i < 300; i++) frame(0, 0.03);
    expect(camera.position.y).toBeGreaterThanOrEqual(ORBIT_RULES.groundClearance - 1e-3);
    expect(camera.position.y).toBeLessThan(0.4);
    // 見上げは、地面に着いた所で止まる（回り始めの見下ろし 11° ＋ 軸に対して下がった 22° ぶん。空だけを見上げる絵にならない）
    const dir = camera.getWorldDirection(new THREE.Vector3());
    expect(Math.asin(dir.y) / DEG).toBeGreaterThan(5);
    expect(Math.asin(dir.y) / DEG).toBeLessThan(15);
    // 軸にした庭の点は、画面に残っている
    const p = ndc(camera, new THREE.Vector3(3, 0, 5));
    expect(Math.abs(p.x)).toBeLessThan(1);
    expect(Math.abs(p.y)).toBeLessThan(1);
  });
  it('下へ回し続けても、真上の少し手前で止まり、ひっくり返らない', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 6, 0)); // 屋根
    for (let i = 0; i < 300; i++) frame(0.01, -0.03);
    // 真上の 4° 手前（決まりの数字そのものと比べると、数字を 0 にしても通ってしまうので、角度で確かめる）
    expect(orbitPolar(camera.position, controls.target) / DEG).toBeCloseTo(4, 2);
    expect(Math.asin(camera.getWorldDirection(new THREE.Vector3()).y) / DEG).toBeCloseTo(-86, 2);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    expect(up.y).toBeGreaterThan(0);
  });
  it('決まりが解けている間（構図を置いた直後など）に回されても、真上の手前では止まる', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    // gestureStart を呼ばない = 決まりは解けたまま
    for (let i = 0; i < 300; i++) frame(0.01, -0.03);
    expect(orbitPolar(camera.position, controls.target) / DEG).toBeCloseTo(4, 2);
    expect(guide.pivot).toBeNull();
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).y).toBeGreaterThan(0);
  });
  it('何も無い所を押して回すと、家のまん中のまわりを回り、家は画面に残る', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(10, 1.6, 22), new THREE.Vector3(2, 3, 0));
    guide.gestureStart();
    expect(guide.beginRotate(null)).toBe('home');
    const d0 = camera.position.distanceTo(new THREE.Vector3(0, 3, 0));
    for (let i = 0; i < 200; i++) {
      frame(0.05, 0);
      expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect)).toBe(true);
    }
    expect(camera.position.distanceTo(new THREE.Vector3(0, 3, 0))).toBeCloseTo(d0, 3);
  });
  it('家が画面に無く、押した所にも何も無いときは「迷子」: 軸を決めない。押しただけでは何も起きず、動かし始めたら全体へ戻してもらう', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(30, 1.6, 30), new THREE.Vector3(60, 1.6, 60));
    const p = camera.position.clone();
    const q = camera.quaternion.clone();
    guide.gestureStart();
    expect(guide.beginRotate(null)).toBe('lost');
    expect(guide.pivot).toBeNull();
    // 押しただけ（動かしていないコマ）: 絵は変わらず、戻す合図も出ない
    frame(0, 0);
    expect(guide.takeRescue()).toBe(false);
    // 動かし始めた: そのコマは取り消して、全体へ戻す合図を 1 回だけ出す
    frame(0.05, 0);
    expect(camera.position.distanceTo(p)).toBeLessThan(1e-9);
    expect(Math.abs(camera.quaternion.dot(q))).toBeCloseTo(1, 9);
    expect(guide.takeRescue()).toBe(true);
    expect(guide.takeRescue()).toBe(false);
  });
  it('全体へ戻っている途中（プログラムが動かしている間）は決まりを休み、着いたあとは、押したままでも決まりが効く', () => {
    let busy = false;
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0), { busy: () => busy });
    guide.gestureStart();
    guide.beginRotate(null);
    // 「全体を見る」が始まった: 押したまま、カメラはプログラムが動かす
    guide.release();
    busy = true;
    camera.position.set(14, 12, 20);
    camera.lookAt(controls.target);
    guide.beforeUpdate();
    expect(controls.maxPolarAngle).toBe(Math.PI);
    guide.afterUpdate(controls.update());
    // 着いた。指は離していないので、そのまま下へ回し続ける: 真上を越えない
    busy = false;
    for (let i = 0; i < 300; i++) frame(0.01, -0.03);
    expect(orbitPolar(camera.position, controls.target) / DEG).toBeCloseTo(4, 2);
    // 上へ回しても、地面より下へ行かない
    for (let i = 0; i < 400; i++) frame(0, 0.03);
    expect(camera.position.y).toBeGreaterThanOrEqual(ORBIT_RULES.groundClearance - 1e-3);
  });
  it('輪切り模型（いつも家のまん中を軸にする場面）では、どこを押しても模型のまん中が軸。回しても遠ざからない', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(0, 14, 18), new THREE.Vector3(0, 1, 0), { pivotHome: () => true, maxPolar: () => ORBIT_RULES.maxPolarModel });
    guide.gestureStart();
    // 模型から離れた敷地の隅を押しても
    expect(guide.beginRotate(new THREE.Vector3(7, 0, 6))).toBe('home');
    expect(guide.pivot!.toArray()).toEqual([0, 3, 0]);
    const d0 = camera.position.distanceTo(new THREE.Vector3(0, 3, 0));
    for (let i = 0; i < 60; i++) frame(0.04, 0.03);
    for (let i = 0; i < 60; i++) frame(0.04, -0.01);
    expect(camera.position.distanceTo(new THREE.Vector3(0, 3, 0))).toBeCloseTo(d0, 2);
  });
  it('回しても家を見失うだけで動けないコマが続いたら、固まったままにせず、全体へ戻す合図を出す', () => {
    // 家は「この視点のこの向き」でしか写らない想定（どちらへ回しても見失う）
    const q0 = new THREE.Quaternion();
    const sees = (_p: THREE.Vector3, q: THREE.Quaternion) => (1 - Math.abs(q.dot(q0)) < 1e-9 ? 1 : 0);
    const { camera, guide, frame } = rig(new THREE.Vector3(12, 1.6, 16), new THREE.Vector3(0, 2, 0), { sees });
    q0.copy(camera.quaternion);
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(5, 3, 4));
    // 少しのあいだ（5 コマ）は、そのまま（すぐには飛ばない）
    for (let i = 0; i < 5; i++) frame(0.02, 0.01);
    expect(guide.takeRescue()).toBe(false);
    expect(1 - Math.abs(camera.quaternion.dot(q0))).toBeLessThan(1e-9);
    // 0.5 秒ほど（30 コマ）続いたら、合図が出ている
    for (let i = 0; i < 25; i++) frame(0.02, 0.01);
    expect(guide.takeRescue()).toBe(true);
  });
  it('屋根の端・壁のすぐ外で、家に背を向けて空だけを見る向きへは回らない。もうそうなっていて何も無い所を押したら「迷子」', () => {
    // 形が写るのは、家のほう（-x の向き）を少しでも向いているときだけ、という想定
    const sees = (_p: THREE.Vector3, q: THREE.Quaternion) => (new THREE.Vector3(0, 0, -1).applyQuaternion(q).x < 0.2 ? 1 : 0);
    // 家を包む箱の隅（屋根の端のすぐ内側。片流れの屋根の低い側の上など、箱の中だが家の外）
    const worst = (guarded: boolean) => {
      let max = -1;
      for (const dir of [1, -1]) {
        const a = rig(new THREE.Vector3(4.9, 5.95, 0), new THREE.Vector3(4.7, 5.95, -3), guarded ? { sees } : {});
        a.guide.gestureStart();
        a.guide.beginRotate(new THREE.Vector3(4.8, 5.95, -2));
        for (let k = 0; k < 80; k++) {
          a.frame(0.03 * dir, 0);
          max = Math.max(max, a.camera.getWorldDirection(new THREE.Vector3()).x);
        }
      }
      return max;
    };
    // 確かめがあれば、どちらへ回しても家に背を向けない。確かめが無ければ（箱だけで見ると）、背を向けてしまう
    expect(worst(true)).toBeLessThan(0.2);
    expect(worst(false)).toBeGreaterThan(0.5);
    // 家に背を向けて空を見ている所から、何も無い所を押す
    const b = rig(new THREE.Vector3(4.9, 5.95, 0), new THREE.Vector3(30, 14, 0), { sees });
    b.guide.gestureStart();
    expect(b.guide.beginRotate(null)).toBe('lost');
    // 離れた所から見ている小さな家は、視線が当たらなくても「画面にある」（箱で判定する）
    const c = rig(new THREE.Vector3(0, 8, 60), new THREE.Vector3(0, 3, 0), { sees: () => 0 });
    c.guide.gestureStart();
    expect(c.guide.beginRotate(null)).toBe('home');
  });
  it('家のすぐそばでは、形が少し（視線の 2 割）しか写らない向きへは回らない・ずらせない（壁の端と空だけの絵にしない）', () => {
    // 壁のすぐ前。家のほう（-z）を向いているほど多く当たり、横を向くと端だけ（2 割）になる想定
    const hits = (_p: THREE.Vector3, q: THREE.Quaternion) => (new THREE.Vector3(0, 0, -1).applyQuaternion(q).z < -0.7 ? 1 : 0.2);
    const a = rig(new THREE.Vector3(0, 1.6, 6), new THREE.Vector3(0, 1.6, 4), { sees: hits });
    a.guide.gestureStart();
    a.guide.beginRotate(new THREE.Vector3(0, 1.6, 4));
    for (let i = 0; i < 120; i++) a.frame(0.03, 0);
    expect(a.camera.getWorldDirection(new THREE.Vector3()).z).toBeLessThan(-0.7);
    // 離れた所から見ているときは、当たる本数が少なくても止めない（小さく写る家）
    const b = rig(new THREE.Vector3(0, 8, 40), new THREE.Vector3(0, 3, 0), { sees: () => 0.1 });
    b.guide.gestureStart();
    b.guide.beginRotate(null);
    let moved = 0;
    for (let i = 0; i < 30; i++) if (b.frame(0.03, 0)) moved++;
    expect(moved).toBe(30);
  });
  it('家が画面の端に残っているだけの視点（家のすぐそば）からでも、端の 1 列ぶんしか写らない向きへは回らない（少しずつ見失っていかない）', () => {
    // まん中あたりにはもう家が無い（2 割）。画面の全体では、家のほう（-z）を向いているほど多く写り、横を向くと 1 列ぶん（1.5 割）になる想定
    const sees = (_p: THREE.Vector3, q: THREE.Quaternion, spread: number) => (spread < 0.8 ? 0.2 : new THREE.Vector3(0, 0, -1).applyQuaternion(q).z < -0.5 ? 0.35 : 0.15);
    const worst = (guarded: boolean) => {
      let max = -1;
      for (const dir of [1, -1]) {
        const { camera, guide, frame } = rig(new THREE.Vector3(0, 1.6, 6), new THREE.Vector3(0, 1.6, 4), guarded ? { sees } : {});
        guide.gestureStart();
        guide.beginRotate(new THREE.Vector3(0, 1.6, 4));
        for (let i = 0; i < 80; i++) {
          frame(0.03 * dir, 0);
          max = Math.max(max, camera.getWorldDirection(new THREE.Vector3()).z);
        }
      }
      return max;
    };
    expect(worst(true)).toBeLessThan(-0.5);
    expect(worst(false)).toBeGreaterThan(0);
  });
  it('家のすぐそばで、家を見失ったまま（空・遠くだけを見て）回し続けたら、全体へ戻す合図を出す', () => {
    // 家を包む箱の隅にいて、形はどこにも写っていない
    const { guide, frame } = rig(new THREE.Vector3(4.9, 5.95, 0), new THREE.Vector3(30, 14, 0), { sees: () => 0 });
    guide.gestureStart();
    // 押した所には物がある（植木など）ので「迷子」ではない
    expect(guide.beginRotate(new THREE.Vector3(7, 3, 0))).toBe('pivot');
    for (let i = 0; i < 5; i++) frame(0.01, 0);
    expect(guide.takeRescue()).toBe(false);
    for (let i = 0; i < 25; i++) frame(0.01, 0);
    expect(guide.takeRescue()).toBe(true);
    // 離れた所で家に背を向けているだけなら、戻さない（押した所を軸に回せる）
    const far = rig(new THREE.Vector3(20, 1.6, 5), new THREE.Vector3(40, 1.6, 9), { sees: () => 0 });
    far.guide.gestureStart();
    expect(far.guide.beginRotate(new THREE.Vector3(10, 0, 6))).toBe('pivot');
    for (let i = 0; i < 40; i++) far.frame(0.01, 0);
    expect(far.guide.takeRescue()).toBe(false);
  });
  it('斜めに回して、上下の分だけが家を見失うときは、左右の分だけ回る（限界に沿って滑る。固まらない）', () => {
    // 水平より 12° 以上見上げると、家は写らない想定
    const sees = (_p: THREE.Vector3, q: THREE.Quaternion) => (new THREE.Vector3(0, 0, -1).applyQuaternion(q).y < Math.sin(12 * DEG) ? 1 : 0);
    const { camera, guide, frame } = rig(new THREE.Vector3(2, 1.5, 1), new THREE.Vector3(-2, 1.5, 0), { sees });
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(-2, 4, 0));
    const yaw0 = Math.atan2(camera.getWorldDirection(new THREE.Vector3()).x, camera.getWorldDirection(new THREE.Vector3()).z);
    for (let i = 0; i < 40; i++) frame(0.02, 0.03);
    const dir = camera.getWorldDirection(new THREE.Vector3());
    // 上下は限界で止まっている
    expect(Math.asin(dir.y) / DEG).toBeLessThan(12);
    expect(Math.asin(dir.y) / DEG).toBeGreaterThan(6);
    // 左右は回り続けている
    expect(Math.abs(Math.atan2(dir.x, dir.z) - yaw0)).toBeGreaterThan(0.3);
    expect(guide.takeRescue()).toBe(false);
  });
  it('壁を突き抜ける回転はしない。壁に当たったら、その場で向きだけ変わる（動かなくならない）', () => {
    // x = 8 に壁がある（カメラは x < 8 側）
    const blocked = (_a: THREE.Vector3, b: THREE.Vector3) => b.x > 7.7;
    const { camera, guide, frame } = rig(new THREE.Vector3(6, 3, 12), new THREE.Vector3(0, 3, 0), { blocked });
    guide.gestureStart();
    guide.beginRotate(null);
    for (let i = 0; i < 200; i++) frame(-0.03, 0);
    expect(camera.position.x).toBeLessThanOrEqual(7.7);
    // 壁に当たっている間のコマ: 位置はそのまま、向きは変わる
    const near = rig(new THREE.Vector3(7.6, 3, 12), new THREE.Vector3(0, 3, 0), { blocked });
    near.guide.gestureStart();
    near.guide.beginRotate(null);
    const p0 = near.camera.position.clone();
    const q0 = near.camera.quaternion.clone();
    expect(near.frame(-0.03, 0)).toBe(true);
    expect(near.camera.position.distanceTo(p0)).toBeLessThan(1e-9);
    expect(q0.angleTo(near.camera.quaternion)).toBeGreaterThan(0.02);
  });
  it('操作していない間は何もしない（真上からの構図・見上げの構図をそのまま保つ）', () => {
    const { camera, controls, guide } = rig(new THREE.Vector3(0.01, 40, 0.02), new THREE.Vector3(0, 0, 0));
    const p0 = camera.position.clone();
    guide.beforeUpdate();
    expect(guide.afterUpdate(controls.update())).toBe(false);
    // 真上の手前で止める決まりは、置いた構図の角度（ほぼ真上）までゆるめる = 構図は動かさない
    expect(controls.minPolarAngle).toBeLessThan(1e-3);
    expect(controls.maxPolarAngle).toBe(Math.PI);
    expect(camera.position.distanceTo(p0)).toBeLessThan(1e-6);
    // 真上からの構図のまま回し始めても、今の角度より戻されない
    guide.gestureStart();
    guide.beginRotate(null);
    guide.beforeUpdate();
    expect(controls.minPolarAngle).toBeLessThan(ORBIT_RULES.minPolar);
    controls.update();
    expect(camera.position.distanceTo(p0)).toBeLessThan(1e-4);
  });
  it('ほかの道具がカメラ操作を止めている間（物を掴んで動かすなど）は、決まりも休む', () => {
    const { camera, controls, guide } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(5, 4, 4));
    controls.enabled = false;
    // 道具が視点を直接動かしても、軸のまわりの回転に直したりしない
    guide.beforeUpdate();
    controls.target.set(1, 2, 0);
    const p0 = camera.position.clone();
    guide.afterUpdate(controls.update());
    expect(controls.maxPolarAngle).toBe(Math.PI);
    expect(camera.position.distanceTo(p0)).toBeLessThan(1e-9);
  });
  it('手を離したあとも、人が操作した視点のままなら決まりが続く。構図を当てたら解ける', () => {
    const { controls, guide } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 0, 0));
    guide.gestureEnd();
    guide.beforeUpdate();
    expect(controls.maxPolarAngle).toBeLessThan(Math.PI);
    guide.release();
    guide.beforeUpdate();
    expect(controls.maxPolarAngle).toBe(Math.PI);
    expect(guide.pivot).toBeNull();
  });
  it('コマ数が少なく慣性が長く続いても、限界に当たって止まったままでも、決まりが続く（真上を越えない）', () => {
    const { camera, controls, guide } = rig(new THREE.Vector3(0, 30, 12), new THREE.Vector3(0, 0, 0));
    const c = controls as unknown as { _rotateUp(a: number): void };
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 0, 0));
    guide.gestureEnd();
    // 慣性で下へ回り続ける（= 真上へ近づく）。途中から限界に当たって動かないコマが続く
    for (let i = 0; i < 8; i++) {
      guide.beforeUpdate();
      c._rotateUp(0.2);
      guide.afterUpdate(controls.update());
      expect(orbitPolar(camera.position, controls.target)).toBeGreaterThanOrEqual(ORBIT_RULES.minPolar - 1e-6);
    }
  });
  it('押している途中でも、ほかの仕組みがカメラを置き直したら決まりを解く（置いた構図が直されない）', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 0, 0));
    frame(0.05, 0);
    camera.position.set(0, 40, 0.001);
    controls.target.set(0, 0, 0);
    camera.lookAt(controls.target);
    guide.beforeUpdate();
    expect(controls.minPolarAngle).toBeLessThan(1e-3);
    expect(guide.pivot).toBeNull();
    // 呼び出し側が操作の一部として動かした分は、sync() で知らせれば解けない
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 0, 0));
    controls.target.set(0, 0, 0.5);
    guide.sync();
    guide.beforeUpdate();
    expect(guide.pivot).not.toBeNull();
  });
  it('手を離したあとに構図が置き直されたら、そこで決まりを解く（真上からの構図をそのまま保つ）', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(12, 6, 16), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 0, 0));
    frame(0.05, 0);
    guide.gestureEnd();
    guide.beforeUpdate();
    guide.afterUpdate(controls.update());
    // 「真上から」のボタン: カメラを直接置く
    camera.position.set(0, 40, 0.001);
    controls.target.set(0, 0, 0);
    camera.lookAt(controls.target);
    const p = camera.position.clone();
    guide.beforeUpdate();
    expect(controls.minPolarAngle).toBeLessThan(1e-3);
    guide.afterUpdate(controls.update());
    expect(camera.position.distanceTo(p)).toBeLessThan(1e-4);
  });
  it('外から回しても、家を包む箱の中（平屋の屋根の上・建物の中）へは振り込まれない', () => {
    for (const dir of [1, -1]) {
      const { camera, guide, frame } = rig(new THREE.Vector3(6, 4, 7), new THREE.Vector3(0, 3, 0));
      guide.gestureStart();
      // 敷地の隅の地面（家の向こう側）を押して回す: 軸から遠いカメラは大きく振られる
      expect(guide.beginRotate(new THREE.Vector3(-6, 0, 6))).toBe('pivot');
      for (let i = 0; i < 150; i++) {
        frame(0.03 * dir, 0);
        expect(house().containsPoint(camera.position)).toBe(false);
      }
    }
    // 箱の中（中庭・室内）から始めた回転は止めない
    const { camera, guide, frame } = rig(new THREE.Vector3(4, 5, 3), new THREE.Vector3(0, 5, 0));
    const p0 = camera.position.clone();
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(0, 5, 0));
    frame(0.1, 0);
    expect(camera.position.distanceTo(p0)).toBeGreaterThan(0.1);
  });
  it('庭先の地面を軸に回しても、家は画面のまん中あたりに残る（外れる分だけ引き戻す。動かなくはならない）', () => {
    for (const dir of [1, -1]) {
      const { camera, guide, frame } = rig(new THREE.Vector3(0, 2, 12), new THREE.Vector3(0, 3, 0));
      guide.gestureStart();
      expect(guide.beginRotate(new THREE.Vector3(6, 0, 6.5))).toBe('pivot');
      let moved = 0;
      for (let i = 0; i < 150; i++) {
        if (frame(0.03 * dir, 0)) moved++;
        expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect, ORBIT_RULES.keepCenter + 1e-3)).toBe(true);
        expect(house().containsPoint(camera.position)).toBe(false);
      }
      // 家がまん中あたりから外れ始めても、引き戻しながら回り続ける（家の中へ入る手前までは止まらない）
      expect(moved).toBeGreaterThan(40);
    }
  });
  it('家から離れた敷地の地面を軸に回して家が外れ始めたら、軸を家のまん中へ引き戻す（らせんを描いて遠ざからない・高さもほぼ変わらない）', () => {
    // 広い敷地: 家は敷地の奥、手前と横に広い庭・駐車場
    const wide = () => scopeFor(house(), { min: new THREE.Vector2(-8, -7), max: new THREE.Vector2(24, 24) });
    for (const dir of [1, -1]) {
      const { camera, guide, frame } = rig(new THREE.Vector3(0, 8, 22), new THREE.Vector3(0, 3, 0), { scope: wide });
      const home = homePivot(wide());
      const pressed = new THREE.Vector3(18, 0, 8);
      // 押した点のまわりを回るだけなら、家からはここまでしか離れない
      const reach = camera.position.distanceTo(pressed) + pressed.distanceTo(home);
      guide.gestureStart();
      // 家の横 15m の敷地の地面を押して、大きく回す
      expect(guide.beginRotate(pressed)).toBe('pivot');
      let moved = 0;
      for (let i = 0; i < 120; i++) {
        if (frame(0.03 * dir, 0)) moved++;
        expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect, ORBIT_RULES.keepCenter + 1e-3)).toBe(true);
        // 押した点のまわりを回る分より遠くへは離れていかない（引き戻しを重ねて、らせんを描いて遠ざかったりしない）
        expect(camera.position.distanceTo(home)).toBeLessThan(reach + 0.5);
      }
      expect(moved).toBeGreaterThan(100);
      // 高さはほぼそのまま（家の真上あたりまで来たときに、家をまん中あたりへ寄せる分だけわずかに動く）
      expect(Math.abs(camera.position.y - 8)).toBeLessThan(0.5);
      // 引き戻したあとの軸（印の位置）は、家のまん中
      expect(guide.pivot!.distanceTo(home)).toBeLessThan(1e-6);
    }
  });
  it('pullBack: 家が画面のまん中あたりから外れた分だけ、画面に平行に引き戻す。家が真後ろなら引き戻せない', () => {
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 2000);
    cam.position.set(40, 10, 40);
    cam.lookAt(0, 2, 0);
    // まん中あたりに写っている: 動かさない
    expect(pullBack(scope(), cam.position, cam.quaternion, 45, 16 / 9)!.length()).toBe(0);
    // 右へ向きを振って、家が画面の左の端へ外れた
    cam.lookAt(40, 2, -20);
    expect(boxInView(house(), cam.position, cam.quaternion, 45, 16 / 9, ORBIT_RULES.keepCenter)).toBe(false);
    const back = pullBack(scope(), cam.position, cam.quaternion, 45, 16 / 9)!;
    expect(back.length()).toBeGreaterThan(1);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    expect(Math.abs(back.dot(fwd))).toBeLessThan(1e-6);
    // 横に外れただけなら、カメラの高さは変えない
    expect(Math.abs(back.y)).toBeLessThan(1e-6);
    const p = cam.position.clone().add(back);
    expect(boxInView(house(), p, cam.quaternion, 45, 16 / 9, ORBIT_RULES.keepCenter)).toBe(true);
    // 最小の分だけ: 半分では足りない
    expect(boxInView(house(), cam.position.clone().addScaledVector(back, 0.5), cam.quaternion, 45, 16 / 9, ORBIT_RULES.keepCenter)).toBe(false);
    // 家に背を向けている
    cam.lookAt(80, 10, 80);
    expect(pullBack(scope(), cam.position, cam.quaternion, 45, 16 / 9)).toBeNull();
  });
  it('家の箱の中・すぐそばで、空だけを見上げる向きへは回らない（形そのものが写っているかを確かめる）', () => {
    // 中庭に立っている想定: 水平より 20° 以上見上げると、家は写らない
    const sees = (_p: THREE.Vector3, q: THREE.Quaternion) => (new THREE.Vector3(0, 0, -1).applyQuaternion(q).y < Math.sin(20 * DEG) ? 1 : 0);
    const { camera, guide, frame } = rig(new THREE.Vector3(2, 1.5, 1), new THREE.Vector3(-2, 1.5, 0), { sees });
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(-2, 4, 0));
    for (let i = 0; i < 80; i++) frame(0, 0.03);
    const pitch = Math.asin(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).y);
    expect(pitch).toBeLessThan(20 * DEG);
    expect(pitch).toBeGreaterThan(10 * DEG);
  });
});

describe('ずらす・寄る・引く', () => {
  it('ずらしても、家が画面のまん中あたりから出ていく手前で止まる（家が画面の隅へ追いやられない）', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(0, 12, 30), new THREE.Vector3(0, 2, 0));
    guide.gestureStart();
    for (let i = 0; i < 200; i++) frame(0, 0, new THREE.Vector3(1.5, 0, 0));
    expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect, ORBIT_RULES.keepCenter)).toBe(true);
    // 止まった位置は、家がまん中あたりに残るぎりぎり（動かせなくなったわけではない）
    expect(camera.position.x).toBeGreaterThan(8);
    expect(camera.position.x).toBeLessThan(30);
  });
  it('家の全体を眺めているときにずらすと、家のまん中が画面の中央 40% から出る手前で止まる（家が端で切れた絵にならない）', () => {
    const { camera, guide, frame } = rig(new THREE.Vector3(0, 12, 30), new THREE.Vector3(0, 2, 0));
    const c = new THREE.Vector3(0, 3, 0);
    guide.gestureStart();
    for (let i = 0; i < 200; i++) frame(0, 0, new THREE.Vector3(1.5, 0, 0));
    expect(Math.abs(ndc(camera, c).x)).toBeLessThan(0.41);
    expect(Math.abs(ndc(camera, c).x)).toBeGreaterThan(0.3);
    expect(keepLevel(scope(), 'move', camera.position, camera.quaternion, camera.fov, camera.aspect, 1e-3)).toBe(3);
  });
  it('keepLevel: 家の全体を眺めている 3／まん中あたりに掛かる 2／画面の端に残る 1／画面に無い 0', () => {
    const q = (pos: THREE.Vector3, to: THREE.Vector3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, to, new THREE.Vector3(0, 1, 0)));
    const lv = (pos: THREE.Vector3, to: THREE.Vector3) => keepLevel(scope(), 'move', pos, q(pos, to), 45, 16 / 9);
    const pos = new THREE.Vector3(0, 3, 30);
    expect(lv(pos, new THREE.Vector3(0, 3, 0))).toBe(3);
    // 家のまん中は中央 60% の外、家の端はまん中あたりに掛かっている
    const mid = new THREE.Vector3(0, 3, 14);
    expect(lv(mid, new THREE.Vector3(7.5, 3, 4))).toBe(2);
    // 家は画面の端に残るだけ
    expect(lv(mid, new THREE.Vector3(12, 3, 4))).toBe(1);
    expect(lv(pos, new THREE.Vector3(60, 3, 0))).toBe(0);
    // 壁のすぐ前まで寄っている（家のまん中は画面の外）: 2
    const near = new THREE.Vector3(4, 1.5, 5);
    expect(lv(near, new THREE.Vector3(4, 1.5, 4))).toBe(2);
    // 周辺まで見る画面（日照）で建物へ寄っていくときは、画面のまん中が建物に当たっていれば 3（建物の角まで寄れる）
    const wide = scopeFor(house(), lot, true);
    expect(keepLevel(wide, 'zoom', near, q(near, new THREE.Vector3(4, 1.5, 4)), 45, 16 / 9)).toBe(3);
    // 寄る・引くは、家と敷地が画面のどこかにあればよい（庭へ寄れる）
    const garden = new THREE.Vector3(7, 0, 6);
    expect(keepLevel(scope(), 'zoom', new THREE.Vector3(12, 3, 10), q(new THREE.Vector3(12, 3, 10), garden), 45, 16 / 9)).toBe(1);
  });
  it('家が画面の端に残るだけの視点からずらしても、家を画面の外へは出せない', () => {
    const pos = new THREE.Vector3(0, 3, 30);
    const { camera, guide, frame } = rig(pos, new THREE.Vector3(18, 3, 0));
    guide.gestureStart();
    for (let i = 0; i < 200; i++) frame(0, 0, new THREE.Vector3(1.5, 0, 0));
    expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect, ORBIT_RULES.viewShrink + 1e-3)).toBe(true);
    // 家のほうへは戻せる
    const x = camera.position.x;
    for (let i = 0; i < 5; i++) frame(0, 0, new THREE.Vector3(-1.5, 0, 0));
    expect(camera.position.x).toBeLessThan(x - 3);
  });
  it('周辺の街並みまで見る画面（日照）でも、建物のまん中は画面の中央 50% に残る（建物が端に細く残るだけの絵にならない）', () => {
    const wide = scopeFor(house(), lot, true);
    const { camera, guide, frame } = rig(new THREE.Vector3(0, 12, 30), new THREE.Vector3(0, 2, 0), { scope: () => wide });
    const c = new THREE.Vector3(0, 3, 0);
    guide.gestureStart();
    for (let i = 0; i < 40; i++) frame(0, 0, new THREE.Vector3(1.5, 0, 0));
    expect(pointInView(c, camera.position, camera.quaternion, camera.fov, camera.aspect, 0.5 + 1e-3)).toBe(true);
    expect(Math.abs(ndc(camera, c).x)).toBeGreaterThan(0.4);
    // 回しても同じ: まわりの家を軸に大きく回して建物が端へ寄り始めたら、建物のまん中へ引き戻す
    guide.gestureEnd();
    guide.gestureStart();
    guide.beginRotate(new THREE.Vector3(40, 0, 10));
    for (let i = 0; i < 120; i++) {
      frame(0.03, 0);
      expect(pointInView(c, camera.position, camera.quaternion, camera.fov, camera.aspect, 0.5 + 0.04)).toBe(true);
    }
  });
  it('限界で止まったあと、計算の誤差ぶんだけ外へずれていても、次の操作で家を逃がさない（真上近くから見下ろしているとき）', () => {
    for (const wide of [true, false]) {
      const sc = scopeFor(house(), lot, wide);
      const shrink = wide ? ORBIT_RULES.viewShrink : ORBIT_RULES.keepCenter;
      // ほぼ真上から見下ろす（引ける限界より手前の高さ）
      const { camera, controls, guide, frame } = rig(new THREE.Vector3(3, wide ? 78 : 40, 5), new THREE.Vector3(0, 0, 0), { scope: () => sc });
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      guide.gestureStart();
      for (let i = 0; i < 60; i++) frame(0, 0, right.clone().multiplyScalar(3));
      guide.gestureEnd();
      const stopped = camera.position.clone();
      expect(boxInView(house(), camera.position, camera.quaternion, camera.fov, camera.aspect, shrink + 1e-3)).toBe(true);
      // OrbitControls の計算し直しで、限界のごくわずか外に出たことにする
      camera.position.addScaledVector(right, 0.02);
      controls.target.addScaledVector(right, 0.02);
      guide.sync();
      // 次の操作でも、同じ向きへはずらせない
      guide.gestureStart();
      for (let i = 0; i < 30; i++) frame(0, 0, right.clone().multiplyScalar(3));
      expect(camera.position.distanceTo(stopped)).toBeLessThan(0.5);
      // 戻る向きへは動かせる
      for (let i = 0; i < 5; i++) frame(0, 0, right.clone().multiplyScalar(-3));
      expect(camera.position.distanceTo(stopped)).toBeGreaterThan(5);
    }
  });
  it('引きすぎない（家が点になる手前）・寄る向きは止めない', () => {
    const sc = scope();
    const q = new THREE.Quaternion();
    const p0 = new THREE.Vector3(0, 3, sc.maxDistance - 5);
    const s = allowedMove(p0, new THREE.Vector3(0, 0, 50), q, 45, 16 / 9, sc);
    expect(p0.z + 50 * s).toBeLessThanOrEqual(sc.maxDistance + 0.1);
    expect(p0.z + 50 * s).toBeGreaterThan(sc.maxDistance - 0.5);
    // すでに限界の外（構図・読み込みの都合）にいても、近づく向きは止めない
    expect(allowedMove(new THREE.Vector3(0, 3, sc.maxDistance + 100), new THREE.Vector3(0, 0, -30), q, 45, 16 / 9, sc)).toBe(1);
  });
  it('遠くの地面へ寄っていっても、家の横を通り過ぎて家が画面から消える手前で止まる', () => {
    const sc = scope();
    const cam = new THREE.PerspectiveCamera(45, 16 / 9);
    cam.position.set(0, 10, 40);
    cam.lookAt(0, 2, 0);
    // 画面の右端の遠くの地面のほうへ進む
    const dir = new THREE.Vector3(0.75, -0.2, -0.6).normalize();
    const s = allowedMove(cam.position, dir.clone().multiplyScalar(80), cam.quaternion, 45, 16 / 9, sc, 'zoom');
    expect(s).toBeLessThan(1);
    const p = cam.position.clone().addScaledVector(dir, 80 * s);
    expect(boxInView(sc.focus, p, cam.quaternion, 45, 16 / 9, ORBIT_RULES.viewShrink)).toBe(true);
  });
  it('画面に掛かっているかの判定: カメラのすぐ下・後ろにある家を「見えている」と答えない', () => {
    const q = (pos: THREE.Vector3, look: THREE.Vector3) => {
      const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 2000);
      cam.position.copy(pos);
      cam.lookAt(look);
      return cam.quaternion.clone();
    };
    // 屋根のすぐ上から空を見上げている: 家は足元にあるが、画面には写っていない
    const up = new THREE.Vector3(2, 8, 1);
    expect(boxInView(house(), up, q(up, new THREE.Vector3(-3, 20, -4)), 45, 16 / 9)).toBe(false);
    // 家に背を向けている
    const back = new THREE.Vector3(0, 2, 9);
    expect(boxInView(house(), back, q(back, new THREE.Vector3(0, 2, 30)), 45, 16 / 9)).toBe(false);
    // 壁のすぐ前で壁を見ている（箱の角はどれも画面の外）・箱の中にいる
    const close = new THREE.Vector3(0, 3, 4.6);
    expect(boxInView(house(), close, q(close, new THREE.Vector3(0, 3, 0)), 45, 16 / 9)).toBe(true);
    const inside = new THREE.Vector3(1, 2, 1);
    expect(boxInView(house(), inside, q(inside, new THREE.Vector3(1, 30, 1.01)), 45, 16 / 9)).toBe(true);
    // 画面の端にだけ掛かっている: 中央 85% で見ると外
    const side = new THREE.Vector3(0, 3, 30);
    const qs = q(side, new THREE.Vector3(26, 3, 0));
    expect(boxInView(house(), side, qs, 45, 16 / 9, 1)).toBe(true);
    expect(boxInView(house(), side, qs, 45, 16 / 9, 0.5)).toBe(false);
  });
  it('空・遠くを指して寄るときは家のまん中へ向かう。家・敷地の物を指していれば、そこへ向かう', () => {
    expect(zoomAim(null, scope())).toEqual({ point: new THREE.Vector3(0, 3, 0), home: true });
    expect(zoomAim(new THREE.Vector3(60, 0, -80), scope()).home).toBe(true);
    const wall = zoomAim(new THREE.Vector3(5, 4, 2), scope());
    expect(wall.home).toBe(false);
    expect(wall.point.toArray()).toEqual([5, 4, 2]);
    expect(zoomAim(new THREE.Vector3(7, 0, 6), scope()).home).toBe(false);
  });
  it('空へ向かって寄っても、屋根を越えて家が画面から消える所までは行かない', () => {
    // 軒の下から空を見上げて寄る（家・敷地を包む箱は足元に残るだけ）
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 2000);
    cam.position.set(6, 2, 5);
    cam.lookAt(new THREE.Vector3(3, 12, 2));
    const d = new THREE.Vector3(3, 12, 2).sub(cam.position).normalize().multiplyScalar(15);
    const s = allowedMove(cam.position, d, cam.quaternion, 45, 16 / 9, scope(), 'zoom');
    expect(s).toBeLessThan(1);
    expect(cam.position.clone().addScaledVector(d, s).y).toBeLessThanOrEqual(6 + 0.05);
  });
  it('ホイール: 面の手前でいったん止まり、外からは壁の向こうの部屋へ抜ける。室内・模型では抜けない', () => {
    const base = { zoomSpeed: 1.2, backRoom: null, passTo: null, blocked: false };
    // 遠くの面へは、距離に比例した一歩
    expect(wheelMove(-1, { ...base, depth: 20 })).toBeCloseTo(20 * 0.2 * 1.2, 6);
    // 近くの面: 小さな一歩（0.12m）で寄り、手前 0.35m で止まる
    expect(wheelMove(-1, { ...base, depth: 0.6 })).toBeCloseTo(0.12, 6);
    expect(wheelMove(-1, { ...base, depth: 0.46 })).toBeCloseTo(0.46 - ORBIT_RULES.surfaceClear, 6);
    // 面の前に着いている: 外からは抜ける先まで、室内・模型では動かない
    expect(wheelMove(-1, { ...base, depth: 0.36, passTo: 0.9 })).toBe(0.9);
    expect(wheelMove(-1, { ...base, depth: 0.36, passTo: null })).toBe(0);
    expect(wheelMove(-1, { ...base, depth: 0.36, passTo: 0.9, blocked: true })).toBe(0);
    // 引く: 外は距離に比例、室内は後ろの壁の手前まで
    expect(wheelMove(1, { ...base, depth: 20 })).toBeCloseTo(-20 * 0.2 * 1.2, 6);
    expect(wheelMove(1, { ...base, depth: 3, blocked: true, backRoom: 0.5 })).toBeCloseTo(-(0.5 - ORBIT_RULES.surfaceClear), 6);
    expect(wheelMove(1, { ...base, depth: 3, blocked: true, backRoom: 0.2 })).toBeCloseTo(0, 9);
  });
  it('壁を抜けるときは、壁の厚み・サッシを越えた先の、部屋の中に降りる（面の中・面のすぐ裏では止まらない）', () => {
    // 外壁（厚み 0.17m）の向こうに 3.6m の部屋
    expect(passLanding([0.17, 3.6])).toBeCloseTo(0.17 + ORBIT_RULES.surfaceClear, 6);
    // ガラス 1 枚の向こうがすぐ部屋
    expect(passLanding([4.2])).toBeCloseTo(ORBIT_RULES.surfaceClear, 6);
    // 向こうに何も無い（独立した壁・塀）
    expect(passLanding([0.15])).toBeCloseTo(0.15 + ORBIT_RULES.surfaceClear, 6);
    // 薄い層が続くだけで居場所が無い（壁の中の収納・パイプスペース）
    expect(passLanding([0.15, 0.3, 0.15, 0.4, 0.2])).toBeNull();
    // 降りる先に要る奥行きを 1.8m にすると、外壁のすぐ裏の物入れ（奥行き 0.9m）には降りず、その先の部屋に降りる
    expect(passLanding([0.17, 0.9, 0.12, 4], ORBIT_RULES.surfaceClear, 1.8)).toBeCloseTo(0.17 + 0.9 + 0.12 + ORBIT_RULES.surfaceClear, 6);
    expect(passLanding([0.17, 0.9, 0.12, 4])).toBeCloseTo(0.17 + ORBIT_RULES.surfaceClear, 6);
  });
  it('外から寄るときは、壁・屋根の 1.5m 手前でいったん止まる（塗りだけ・板だけの絵にしない）。さらに寄ると向こうの部屋へ', () => {
    const c = { blocked: false, passTo: 2.4, backRoom: null, zoomSpeed: 1.2, clear: 1.5 };
    // 壁まで 2m: 0.5m だけ進んで、1.5m 手前で止まる
    expect(wheelMove(-2, { ...c, depth: 2 })).toBeCloseTo(0.5, 6);
    // 1.5m 手前に着いている: 向こうの部屋へ抜ける
    expect(wheelMove(-1, { ...c, depth: 1.5 })).toBe(2.4);
    // 抜けられない（屋根・床）: 止まったまま
    expect(wheelMove(-1, { ...c, depth: 1.5, passTo: null })).toBe(0);
  });
  it('指 2 本を広げて寄るときも、面の手前に残す距離より近づかない', () => {
    // 壁は z = 4。調べる動きの先が壁の 0.2m 手前まで届いたら「突き抜ける」
    const blocked = (_a: THREE.Vector3, b: THREE.Vector3) => b.z < 4.2;
    const near = (clear?: number) => {
      const { camera, controls, guide, frame } = rig(new THREE.Vector3(0, 1.6, 14), new THREE.Vector3(0, 1.6, 4), { blocked, ...(clear ? { clear: () => clear } : {}) });
      const sc = controls as unknown as { _scale: number };
      guide.gestureStart();
      for (let i = 0; i < 60; i++) {
        sc._scale = 0.92;
        frame(0, 0);
      }
      return camera.position.z;
    };
    expect(near(1.5)).toBeGreaterThan(5.69);
    expect(near(1.5)).toBeLessThan(7);
    expect(near()).toBeLessThan(5);
  });
  it('屋根の上では、屋根の面からの高さで数える（屋根のすぐ上から見下ろして、屋根の板だけの絵にしない）', () => {
    // 屋根（高さ 6m）の上 3.5m。家の箱の真上
    const below = (p: THREE.Vector3) => (Math.abs(p.x) <= 5 && Math.abs(p.z) <= 4 ? 6 : 0);
    const { camera, guide, frame } = rig(new THREE.Vector3(1, 9.5, 1), new THREE.Vector3(-4, 8.5, -3), { below });
    guide.gestureStart();
    guide.beginRotate(null);
    for (let i = 0; i < 150; i++) {
      frame(0.01, -0.03);
      const down = -Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
      expect(down).toBeLessThan(maxDownAt(camera.position.y - below(camera.position)) + 0.05);
    }
  });
});

describe('外で、地面を近くから見下ろさない', () => {
  it('低いカメラほど、見下ろしは浅く。4m より高ければ真上の手前まで', () => {
    expect(maxDownAt(0.5) / DEG).toBeCloseTo(7.18, 1);
    expect(maxDownAt(1.6) / DEG).toBeCloseTo(23.58, 1);
    expect(maxDownAt(4) / DEG).toBeCloseTo(90, 6);
    expect(maxDownAt(30) / DEG).toBeCloseTo(90, 6);
    expect(maxDownAt(-1)).toBe(0);
  });
  it('低い所から見下ろす向きへ回しても、地面すれすれで真下を向く姿勢・地面の下へは行かない（軸が横や後ろにあっても）', () => {
    // 家の横の通路に立って、壁沿いを見上げている。軸は、家の中・足元・家の向こうの地面など
    // （家を見失って軸が家のまん中へ移ったあとは、軸がカメラの横・後ろに来ることがある）
    for (const pivot of [null, new THREE.Vector3(-5, 0.5, 3.5), new THREE.Vector3(-7, 0, 3), new THREE.Vector3(5, 0.2, 4), new THREE.Vector3(6, 0, 6)]) {
      for (const yaw of [0.02, -0.02, 0]) {
        const { camera, guide, frame } = rig(new THREE.Vector3(-7.5, 1.4, 1), new THREE.Vector3(-7.9, 2.0, -0.3));
        guide.gestureStart();
        guide.beginRotate(pivot);
        for (let i = 0; i < 150; i++) {
          frame(yaw, -0.03);
          const down = -Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
          expect(camera.position.y).toBeGreaterThan(ORBIT_RULES.groundClearance - 0.03);
          expect(down).toBeLessThan(maxDownAt(camera.position.y) + 0.05);
        }
      }
    }
  });
  it('見下ろしたまま地面へ寄っていくと、その角度で見下ろせる高さで止まる。水平に近い向きなら地面すれすれまで', () => {
    // 高さ 10m から 45° で見下ろして、9.5m ぶん下がろうとする: 4 × sin45° = 2.83m で止まる
    const s = groundLookStop(10, -9.5, 0, 45 * DEG);
    expect(10 - 9.5 * s).toBeCloseTo(2.83, 2);
    // もう止まる高さにいる: それ以上は降りない。上がる・水平に動くのは止めない
    expect(groundLookStop(1.5, -0.5, 0, 45 * DEG)).toBe(0);
    expect(groundLookStop(1.5, 0.5, 0, 45 * DEG)).toBe(1);
    expect(groundLookStop(1.5, 0, 0, 45 * DEG)).toBe(1);
    // 見上げ・水平: この決まりでは止めない
    expect(groundLookStop(1.5, -1, 0, 0)).toBe(1);
    expect(groundLookStop(1.5, -1, 0, -10 * DEG)).toBe(1);
    // 傾斜地: その場所の地面の高さから数える
    expect(3 + 6 - 6 * groundLookStop(3 + 6, -6, 3, 30 * DEG)).toBeCloseTo(3 + 2, 6);
  });
});

describe('全体を見る・ダブルクリック', () => {
  it('全体を見る: 家の全体が画面に入り、今見ている側から見下ろす', () => {
    const from = new THREE.Vector3(-30, 1, 2);
    const v = fitView(house(), 45, 16 / 9, from, new THREE.Vector3(0, 0, 1));
    expect(v.target.toArray()).toEqual([0, 3, 0]);
    expect(v.pos.x).toBeLessThan(-8); // 同じ側（西）から
    expect(v.pos.y).toBeGreaterThan(6);
    const cam = new THREE.PerspectiveCamera(45, 16 / 9);
    cam.position.copy(v.pos);
    cam.lookAt(v.target);
    for (const x of [-5, 5]) for (const y of [0, 6]) for (const z of [-4, 4]) {
      const p = ndc(cam, new THREE.Vector3(x, y, z));
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
    // 縦長の画面（スマホ）でも全体が入る
    const tall = fitView(house(), 45, 9 / 16, from, new THREE.Vector3(0, 0, 1));
    const cam2 = new THREE.PerspectiveCamera(45, 9 / 16);
    cam2.position.copy(tall.pos);
    cam2.lookAt(tall.target);
    for (const x of [-5, 5]) for (const z of [-4, 4]) expect(Math.abs(ndc(cam2, new THREE.Vector3(x, 3, z)).x)).toBeLessThan(1);
    // カメラが家の中・真上にいるときは、決めた方角（道路側）から
    const inside = fitView(house(), 45, 16 / 9, new THREE.Vector3(0.2, 1.5, 0.3), new THREE.Vector3(0, 0, 1));
    expect(inside.pos.z).toBeGreaterThan(8);
  });
  it('ダブルクリック: その点が画面のまん中に来る。向きと奥行きは変えない', () => {
    const cam = new THREE.PerspectiveCamera(45, 16 / 9);
    cam.position.set(14, 7, 18);
    cam.lookAt(0, 2, 0);
    const f = cam.getWorldDirection(new THREE.Vector3());
    const hit = new THREE.Vector3(5, 4, 4);
    const depth = hit.clone().sub(cam.position).dot(f);
    const v = centerOn(cam.position, f, hit, 0.25);
    expect(v.target.distanceTo(hit)).toBe(0);
    expect(v.pos.distanceTo(hit)).toBeCloseTo(depth, 6);
    expect(v.target.clone().sub(v.pos).normalize().dot(f)).toBeCloseTo(1, 6);
    // 地面より下へずれるときは、地面の上に留める
    const low = centerOn(new THREE.Vector3(0, 1, 10), new THREE.Vector3(0, 0, -1), new THREE.Vector3(3, 0, 0), 0.25);
    expect(low.pos.y).toBe(0.25);
  });
});

describe('輪切り模型へ寄る: 切り口より下へは降りない', () => {
  const model = () => new THREE.Box3(new THREE.Vector3(-5, 0, -4), new THREE.Vector3(5, 2.2, 4));

  it('上から模型の床へ寄ると、箱の上の面の手前で止まる', () => {
    const p0 = new THREE.Vector3(0, 10, 6);
    const d = new THREE.Vector3(0, -9.5, -5.7); // 床の点のすぐ手前まで
    const s = stayOutside(model(), p0, d);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThan(1);
    const at = p0.clone().addScaledVector(d, s);
    expect(at.y).toBeGreaterThanOrEqual(2.2);
    expect(at.y).toBeLessThan(2.25);
  });

  it('箱に届かない動き・箱から離れる動き・箱の横を通る動きは止めない', () => {
    expect(stayOutside(model(), new THREE.Vector3(0, 10, 6), new THREE.Vector3(0, -3, -2))).toBe(1);
    expect(stayOutside(model(), new THREE.Vector3(0, 4, 6), new THREE.Vector3(0, 5, 3))).toBe(1);
    expect(stayOutside(model(), new THREE.Vector3(9, 1, 0), new THREE.Vector3(0, 0, -20))).toBe(1);
  });

  it('箱の中から始めた動きは止めない（中から外へ出られる）', () => {
    expect(stayOutside(model(), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0.5, 1))).toBe(1);
  });

  it('箱の面のすぐ上にいて、さらに降りようとしても動かない', () => {
    expect(stayOutside(model(), new THREE.Vector3(0, 2.2005, 0), new THREE.Vector3(0, -1, 0))).toBe(0);
  });
});

describe('引くとき、カメラの高さを下げない', () => {
  it('見上げたまま引く（指 2 本でつまむ）と、高さはそのままで後ろへ下がる', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(0, 1.5, 14), new THREE.Vector3(0, 5, 0));
    const c = controls as unknown as { _scale: number };
    guide.gestureStart();
    for (let i = 0; i < 10; i++) {
      c._scale = 1.1;
      frame(0, 0);
    }
    expect(camera.position.z).toBeGreaterThan(25);
    expect(camera.position.y).toBeCloseTo(1.5, 6);
  });
  it('家が画面の端にあるまま引くと、家のほうへ少しずつ向き直り、引ききったときに家がまん中に来る（まわりの街並みだけの絵にならない）', () => {
    // 道に立って、家を左の端に見ながら（家のまん中は画面の外）引いていく
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(6, 1.6, 16), new THREE.Vector3(20, 1.6, 0));
    const c = new THREE.Vector3(0, 3, 0);
    expect(keepLevel(scope(), 'move', camera.position, camera.quaternion, camera.fov, camera.aspect)).toBeLessThan(3);
    const sc = controls as unknown as { _scale: number };
    guide.gestureStart();
    for (let i = 0; i < 12; i++) {
      sc._scale = 1.1;
      frame(0, 0);
    }
    expect(keepLevel(scope(), 'move', camera.position, camera.quaternion, camera.fov, camera.aspect)).toBe(3);
    expect(Math.abs(ndc(camera, c).x)).toBeLessThan(0.4);
    // 視線の先の点は、視線の上にある（次のコマで向きが跳ねない）
    const dir = camera.getWorldDirection(new THREE.Vector3());
    expect(controls.target.clone().sub(camera.position).normalize().dot(dir)).toBeCloseTo(1, 6);
    // 上下はひっくり返らない
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).y).toBeGreaterThan(0.9);
  });
  it('steerHome: 家の全体を眺めているとき・家の箱の中にいるとき・寄るときは、向きを変えない', () => {
    const a = rig(new THREE.Vector3(0, 8, 22), new THREE.Vector3(0, 3, 0));
    expect(a.guide.steerHome(2)).toBe(false);
    const b = rig(new THREE.Vector3(2, 1.5, 1), new THREE.Vector3(30, 1.5, 1));
    expect(b.guide.steerHome(2)).toBe(false);
    const c = rig(new THREE.Vector3(6, 1.6, 16), new THREE.Vector3(20, 1.6, 0));
    const q = c.camera.quaternion.clone();
    expect(c.guide.steerHome(0)).toBe(false);
    expect(c.guide.steerHome(2)).toBe(true);
    expect(1 - Math.abs(c.camera.quaternion.dot(q))).toBeGreaterThan(1e-6);
  });
  it('見下ろして引くときは、これまでどおり後ろ上へ（高さは上がる）', () => {
    const { camera, controls, guide, frame } = rig(new THREE.Vector3(0, 10, 14), new THREE.Vector3(0, 2, 0));
    const c = controls as unknown as { _scale: number };
    guide.gestureStart();
    c._scale = 1.2;
    frame(0, 0);
    expect(camera.position.y).toBeGreaterThan(10.5);
  });
  it('backLift: 後ろ下へ下がる動きだけを持ち上げる。下へずらす動き・寄る動きはそのまま', () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0, 0)); // 少し見上げている
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    expect(backLift(fwd.clone().multiplyScalar(-3), q)).toBeCloseTo(3 * fwd.y, 6);
    expect(backLift(new THREE.Vector3(0, -1, 0).applyQuaternion(q), q)).toBe(0); // 画面の下へずらす
    expect(backLift(fwd.clone().multiplyScalar(2), q)).toBe(0); // 寄る
    const down = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0, 0)); // 見下ろしている
    expect(backLift(new THREE.Vector3(0, 0, 1).applyQuaternion(down).multiplyScalar(3), down)).toBe(0);
  });
});
