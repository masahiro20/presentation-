/**
 * 3D の動かし方の決まり（どこを軸に回るか・どこまで回せるか・どこまで寄れる／引けるか）。
 *
 * 設計の専門でない人（お客様・営業）が、地図や不動産の 3D で慣れている動きに合わせる:
 *  - 回す軸は、押した所にある物（家・敷地の地面）。何も無い所（空・遠くの地面）を押したら家のまん中
 *  - カメラは地面より下へ行かない。見下ろしは真上の少し手前まで、見上げはカメラが地面に着くまで
 *  - 回しても・ずらしても・寄っても引いても、家が画面から出ていかない。壁や屋根の中で止まらない
 *
 * ここには画面（DOM）に触らない計算だけを置く。Viewer（プレゼンツールの 3D・体験リンク・日照のステップ）と
 * StudyScene（日照だけのツール）が同じ決まりで動く。
 */
import * as THREE from 'three';

const DEG = Math.PI / 180;

/** 決まりの数字 */
export const ORBIT_RULES = {
  /** 見下ろしは真上の少し手前まで（真上まで行くと、左右に回したとき画面がその場で回るだけになり、向きが分からなくなる） */
  minPolar: 4 * DEG,
  /** 見上げの上限（軸が高い所にあり、カメラがその下へ回り込むとき）。真下から見上げてひっくり返る手前で止める */
  maxPolar: 165 * DEG,
  /** カメラは地面からこの高さより下へ行かない (m) */
  groundClearance: 0.25,
  /** 敷地の外でも、この距離までは押した所を軸にする (m)。前の道路・隣地の際まで */
  pivotReach: 4,
  /** 回す・ずらすとき、家を包む箱のどこかが画面のまん中（中央 25%）に掛かるようにする。家が画面の隅へ追いやられない */
  keepCenter: 0.25,
  /** 家の形そのものが写っているかを確かめる範囲（画面の中央 45%）。OrbitEnv.sees */
  sightSpread: 0.45,
  /** 輪切り模型は、いつも上からのぞき込む（水平より 10° 以上見下ろす）。横から・下から見ると、模型の壁の切り口と空だけになる */
  maxPolarModel: 80 * DEG,
  /**
   * 「動かす前は画面に残っていた」と見なす幅（画面の割合）。限界で止まった視点は、計算の誤差でごくわずかに限界の外へ出ることがある。
   * そこを「もう外れている」と見なすと、次の操作から決まりが効かなくなり、家が画面から出ていく
   */
  keepSlack: 0.04,
  /** 寄るときは家と敷地が、周辺の街並みまで見る画面では計画の建物が、画面の中央 85% に残ればよい */
  viewShrink: 0.85,
  /** 引ける限界: 家の大きさ（外接する球の半径）の何倍まで離れられるか。家が点になる手前 */
  maxDistanceFactor: 8,
  /** 周辺の街並みまで見る画面（日照）での倍率 */
  maxDistanceFactorWide: 60,
  /** 周辺の街並みまで見る画面で、軸・画面に残す範囲を家のまわりへ広げる幅 (m) */
  wideMargin: 90,
  /** 寄るとき、面の手前に残す距離 (m)。これより近いと面が欠けて向こうが透ける */
  surfaceClear: 0.35,
  /** 輪切り模型で、壁の切り口からカメラまでに残す高さ (m)。これより下（壁と壁の間）へは降りない */
  modelClear: 0.4,
} as const;

/** 場面の大きさ（決まりの物差し） */
export interface OrbitScope {
  /** 家の箱 */
  house: THREE.Box3;
  /** 軸にしてよい・画面に残す範囲（家と敷地。日照では周辺まで） */
  focus: THREE.Box3;
  /** focus の外でも、この距離までは押した所を軸にする (m) */
  pivotReach: number;
  /** 家のまん中からカメラまでの距離の上限 (m) */
  maxDistance: number;
  /** 周辺の街並みまで見る画面か */
  wide: boolean;
}

/**
 * 画面に残すもの。
 *  - 回す・ずらすとき: 家そのものが、画面のまん中あたりに
 *  - 寄るとき: 家と敷地が、画面のどこかに（庭・駐車場へ寄れる）
 *  - 周辺の街並みまで見る画面（日照）: 計画の建物が、画面のどこかに（まわりの家・影の落ちる先を広く見られるが、建物を見失わない）
 */
export function keepOf(scope: OrbitScope, kind: 'move' | 'zoom'): { box: THREE.Box3; shrink: number } {
  if (scope.wide) return { box: scope.house, shrink: ORBIT_RULES.viewShrink };
  if (kind === 'zoom') return { box: scope.focus, shrink: ORBIT_RULES.viewShrink };
  return { box: scope.house, shrink: ORBIT_RULES.keepCenter };
}

/** 家の箱（と敷地の範囲）から、場面の大きさを決める。wide = 周辺の街並みまで見る画面（日照） */
export function scopeFor(house: THREE.Box3, lot: { min: THREE.Vector2; max: THREE.Vector2 } | null, wide = false): OrbitScope {
  const focus = house.clone();
  if (lot) {
    focus.expandByPoint(new THREE.Vector3(lot.min.x, house.min.y, lot.min.y));
    focus.expandByPoint(new THREE.Vector3(lot.max.x, house.min.y, lot.max.y));
  } else {
    // 敷地が分からないときは、家のまわり 6m（庭・駐車場のぶん）
    focus.min.x -= 6;
    focus.min.z -= 6;
    focus.max.x += 6;
    focus.max.z += 6;
  }
  focus.min.y = Math.min(focus.min.y, 0);
  if (wide) {
    focus.min.x -= ORBIT_RULES.wideMargin;
    focus.min.z -= ORBIT_RULES.wideMargin;
    focus.max.x += ORBIT_RULES.wideMargin;
    focus.max.z += ORBIT_RULES.wideMargin;
    focus.max.y += 30;
  }
  const r = Math.max(4, house.getSize(new THREE.Vector3()).length() / 2);
  return { house: house.clone(), focus, pivotReach: ORBIT_RULES.pivotReach, maxDistance: r * (wide ? ORBIT_RULES.maxDistanceFactorWide : ORBIT_RULES.maxDistanceFactor), wide };
}

/** 家のまん中（高さも家のまん中）。何も無い所を押したときの軸 */
export function homePivot(scope: OrbitScope): THREE.Vector3 {
  return scope.house.getCenter(new THREE.Vector3());
}

/**
 * 回す軸を決める。押した所に物があり、それが家・敷地（とそのすぐ外）なら、その点。
 * 空・遠くの地面・遠くの街並みを押したときは家のまん中（遠くの点を軸にすると、家が大きく振られて画面から出ていく）。
 *
 * view を渡すと、手前の地面も家のまん中にする: 家を眺めているとき（家が画面にある）に、家よりずっと手前の地面
 * （カメラの足元の道路・庭先）を軸にすると、少し回しただけで視線が大きく振れ、家が画面から出ていく。
 */
export function choosePivot(hit: THREE.Vector3 | null, scope: OrbitScope, view?: { pos: THREE.Vector3; houseInView: boolean }): { point: THREE.Vector3; home: boolean } {
  const home = { point: homePivot(scope), home: true };
  if (!hit || scope.focus.distanceToPoint(hit) > scope.pivotReach) return home;
  if (view?.houseInView && scope.house.distanceToPoint(hit) > 0.5) {
    const toHouse = scope.house.distanceToPoint(view.pos);
    if (toHouse > 2 && view.pos.distanceTo(hit) < toHouse * 0.5) return home;
  }
  return { point: hit.clone(), home: false };
}

/** カメラの上下の角度（軸の真上 = 0、水平 = 90°、軸より下から見上げる = 90° より大きい） */
export function orbitPolar(pos: THREE.Vector3, target: THREE.Vector3): number {
  const dy = pos.y - target.y;
  const d = pos.distanceTo(target);
  return d < 1e-9 ? Math.PI / 2 : Math.acos(Math.max(-1, Math.min(1, dy / d)));
}

/**
 * 軸（pivot）のまわりに見上げる向きへ回していったとき、カメラの高さが minY を下回らない上下の角度の上限。
 * right = カメラの右向き（水平）。今の角度（polarNow）より小さい値は返さない（今より戻されることはない）。
 *
 * カメラは軸を中心とする円の上を動く。円が地面に届かなければ（軸が高く、カメラが近い）absMax まで回せる。
 */
export function maxPolarAboveGround(pos: THREE.Vector3, right: THREE.Vector3, polarNow: number, pivot: THREE.Vector3, minY: number, absMax: number = ORBIT_RULES.maxPolar): number {
  const cap = Math.max(polarNow, absMax);
  // w = 軸から見たカメラ。right のまわりに a だけ回すと、高さは A cos a + B sin a
  const A = pos.y - pivot.y;
  const B = right.z * (pos.x - pivot.x) - right.x * (pos.z - pivot.z);
  const h = minY - pivot.y;
  const M = Math.hypot(A, B);
  if (M < 1e-6) return cap; // カメラが軸の上にある（その場で見回す）: 高さは変わらない
  if (h <= -M) return cap; // 円のどこも地面より上
  if (A <= h) return polarNow; // すでに地面の高さ: これ以上は下げない
  const delta = Math.atan2(B, A);
  let a = delta + Math.acos(Math.max(-1, Math.min(1, h / M)));
  // 今（a = 0）から見上げる向き（a > 0）へ進んで、最初に地面に着く角度
  a = ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return Math.min(cap, polarNow + a);
}

/**
 * 視線の先の点（target）を中心とする回転を、軸（pivot）を中心とする回転に直すための平行移動。
 * カメラと target の両方にこの分を足すと、軸にした点が画面の同じ場所に留まる。
 */
export function pivotShift(pivot: THREE.Vector3, target: THREE.Vector3, qBefore: THREE.Quaternion, qAfter: THREE.Quaternion): THREE.Vector3 {
  const q = qAfter.clone().multiply(qBefore.clone().invert());
  const v = pivot.clone().sub(target);
  return v.clone().sub(v.clone().applyQuaternion(q));
}

/** 箱が画面（の中央 shrink の範囲）に掛かっているか */
export function boxInView(box: THREE.Box3, pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number, shrink = 1): boolean {
  if (box.isEmpty()) return false;
  // 箱の 6 つの面を、画面の四辺と手前の面で切り取り、残る所があれば「掛かっている」。
  // （面の向きだけで見る簡易な判定は、カメラのすぐ後ろ・下にある大きな箱を「見えている」と答えてしまう）
  const t = Math.tan((fovDeg * DEG) / 2) * shrink;
  const ta = t * aspect;
  const near = 0.05;
  const inv = quat.clone().invert();
  const c: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) c.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(pos).applyQuaternion(inv));
  // カメラは -z を向く。それぞれ 0 以上なら画面の内側
  const sides: ((v: THREE.Vector3) => number)[] = [(v) => -v.z - near, (v) => v.x - ta * v.z, (v) => -v.x - ta * v.z, (v) => v.y - t * v.z, (v) => -v.y - t * v.z];
  const faces = [
    [0, 1, 3, 2],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 2, 6, 4],
    [1, 3, 7, 5],
  ];
  for (const f of faces) {
    let poly = f.map((i) => c[i]);
    for (const side of sides) {
      poly = clipPolygon(poly, side);
      if (!poly.length) break;
    }
    if (poly.length) return true;
  }
  return false;
}

/** 多角形を、f(v) >= 0 の側だけ残して切る */
function clipPolygon(poly: THREE.Vector3[], f: (v: THREE.Vector3) => number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) out.push(a.clone().lerp(b, fa / (fa - fb)));
  }
  return out;
}

/** 0〜1 のうち、ok が成り立ついちばん大きい割合（今すでに成り立っていなければ止めない = 1） */
export function allowedFraction(ok: (s: number) => boolean): number {
  if (ok(1)) return 1;
  if (!ok(0)) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * カメラを p0 から d だけ平行に動かす（ずらす・寄る・引く）とき、どこまで動かしてよいか（0〜1）。
 *  - 動かす前に画面に残っていた家（kind 'zoom' では家と敷地）が、画面から出ていく手前まで
 *  - 家から離れすぎる（家が点になる）手前まで。近づく向きは止めない
 */
export function allowedMove(p0: THREE.Vector3, d: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number, scope: OrbitScope, kind: 'move' | 'zoom' = 'move'): number {
  const c = homePivot(scope);
  const dist0 = p0.distanceTo(c);
  const keep = keepOf(scope, kind);
  const seen0 = boxInView(keep.box, p0, quat, fovDeg, aspect, keep.shrink + ORBIT_RULES.keepSlack);
  const p = new THREE.Vector3();
  return allowedFraction((s) => {
    p.copy(p0).addScaledVector(d, s);
    if (seen0 && s > 0 && !boxInView(keep.box, p, quat, fovDeg, aspect, keep.shrink)) return false;
    const dist = p.distanceTo(c);
    return dist <= scope.maxDistance || dist <= dist0 + 1e-6;
  });
}

/**
 * 外から回す・ずらす動きで、家の箱（屋根の上の空間も含む、家を包む箱）の中へ入っていくか。
 * 家の外を回っているカメラが、平屋の屋根の上や建物の中へ振り込まれると、家の全体が見えなくなる。
 * 箱の中（中庭・室内）から始めた動きは止めない。寄る動き（ホイール）は別の決まり（面の手前で止まる・窓から部屋へ抜ける）
 */
export function entersHouse(scope: OrbitScope, p0: THREE.Vector3, p1: THREE.Vector3): boolean {
  return !scope.house.containsPoint(p0) && scope.house.containsPoint(p1);
}

/**
 * 箱の外から d だけ進むとき、箱に入る手前まで進める割合（0〜1）。箱に入らなければ 1。箱の中から始めた動きは止めない（1）。
 * 輪切り模型へ寄るときに使う: 模型は上からのぞき込む物なので、切り口より下（壁と壁の間）へはカメラを降ろさない
 */
export function stayOutside(box: THREE.Box3, p0: THREE.Vector3, d: THREE.Vector3): number {
  const len = d.length();
  if (len < 1e-9 || box.isEmpty() || box.containsPoint(p0)) return 1;
  const hit = new THREE.Ray(p0, d.clone().divideScalar(len)).intersectBox(box, new THREE.Vector3());
  if (!hit) return 1;
  const at = hit.distanceTo(p0);
  return at >= len ? 1 : Math.max(0, (at - 1e-3) / len);
}

/**
 * 画面のまん中あたりから外れた家を、まん中あたりへ引き戻す平行移動（画面に平行。カメラと視線の先の両方に足す）。
 * 家のまん中が画面のまん中に来る向きへ、家が掛かるところまでの最小の分だけ。家が真後ろにあって引き戻せないときは null
 */
export function pullBack(scope: OrbitScope, pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number): THREE.Vector3 | null {
  const keep = keepOf(scope, 'move');
  if (boxInView(keep.box, pos, quat, fovDeg, aspect, keep.shrink)) return new THREE.Vector3();
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  const rel = homePivot(scope).sub(pos);
  const depth = rel.dot(fwd);
  if (depth < 0.5) return null;
  const lateral = rel.addScaledVector(fwd, -depth);
  // まず横へだけ（カメラの高さを変えない）。それで戻らないとき（上下に外れている）は、上下も含めて
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
  const p = new THREE.Vector3();
  for (const move of [right.multiplyScalar(lateral.dot(right)), lateral]) {
    const ok = (k: number) => boxInView(keep.box, p.copy(pos).addScaledVector(move, k), quat, fovDeg, aspect, keep.shrink);
    if (!ok(1)) continue;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) hi = mid;
      else lo = mid;
    }
    return move.multiplyScalar(hi);
  }
  return null;
}

/**
 * 壁・窓の向こうへ抜けるときの着地点（最初に当たった面から先の距離）。抜けられないときは null。
 * gaps = 最初の面から先の、面と面の間隔を手前から順に（その先に面が無ければ、そこで終わり）。
 * 壁の厚み・サッシ・ガラスのような薄い層を 3 枚まで越え、その先にカメラの居場所（clear の 2 倍以上の空き）がある所に降りる。
 * 面の中・面のすぐ裏では止まらない（面が欠けて見える）。
 */
export function passLanding(gaps: number[], clear: number = ORBIT_RULES.surfaceClear): number | null {
  let off = 0;
  for (let i = 0; i < 4; i++) {
    const g = gaps[i];
    if (g === undefined || g >= clear * 2) return off + clear;
    off += g;
  }
  return null;
}

/**
 * 寄る・引く向き: カーソルの下に家・敷地の物があれば、そこへ向かう。空・遠くの地面・遠くの街並みを指しているときは
 * 家のまん中へ向かう（空へ向かって寄ると、屋根を越えて家が画面から消える）。返り値 = 向かう先の点
 */
export function zoomAim(hit: THREE.Vector3 | null, scope: OrbitScope): { point: THREE.Vector3; home: boolean } {
  if (!hit || scope.focus.distanceToPoint(hit) > scope.pivotReach) return { point: homePivot(scope), home: true };
  return { point: hit.clone(), home: false };
}

export interface WheelContext {
  /** カーソルの下の面までの距離（無ければ null） */
  depth: number | null;
  /** 室内・輪切り模型を見ているとき（壁・床は抜けない） */
  blocked: boolean;
  /** 面の向こうへ抜けるときの進む距離（抜けられない・抜けさせないときは null） */
  passTo: number | null;
  /** 引くとき: カメラの後ろの面までの距離（室内だけ。無ければ null） */
  backRoom: number | null;
  zoomSpeed: number;
}

/**
 * ホイール 1 回ぶんの進む距離（+ で前へ、- で後ろへ）。notch < 0 が寄る。
 * 面までの距離に比例した一歩で進み、面の手前（surfaceClear）でいったん止まる。そこからさらに寄ると、
 * 外から見ているときは壁・窓の向こうの部屋へ抜ける（passTo）。室内・模型では止まったまま。
 * 室内で引くときは、後ろの壁の手前まで。
 */
export function wheelMove(notch: number, c: WheelContext): number {
  if (!notch) return 0;
  const clear = ORBIT_RULES.surfaceClear;
  const d = c.depth ?? 12;
  const near = d < 8;
  const k = (near ? 0.11 : 0.2) * c.zoomSpeed;
  const step = Math.max(near ? 0.12 : 0.25, Math.min(60, d * k)) * Math.min(2, Math.abs(notch));
  if (notch > 0) {
    if (c.blocked && c.backRoom != null) return -Math.max(0, Math.min(step, c.backRoom - clear));
    return -step;
  }
  if (c.depth == null) return step;
  const room = c.depth - clear;
  if (step <= room) return step;
  // 面の手前までは一歩で寄る。もう面の前に着いているときだけ、向こうへ抜ける
  if (room > 0.1) return room;
  if (c.blocked) return 0;
  return c.passTo ?? 0;
}

/**
 * 引く動き d（おもに後ろへ下がる動き）がカメラを下げるとき、その下がる分（m。持ち上げて打ち消す量）。下げない動きなら 0。
 * 見上げたまま引くと、視線の逆向き（後ろ下）へ進んで地面まで沈んでいく。人が後ろへ下がるときのように、高さはそのままにする。
 * ずらす動き（画面に平行）は対象外（下へずらせる）
 */
export function backLift(d: THREE.Vector3, quat: THREE.Quaternion): number {
  if (d.y >= 0) return 0;
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  return d.dot(fwd) < -0.5 * d.length() ? -d.y : 0;
}

/**
 * 「全体を見る」の視点: 箱の全体が画面に入る距離から、斜め上から見下ろす。
 * from（今のカメラ）が箱の外にあれば、その方角のまま引く（見ている側を変えない）。無ければ fallbackDir の方角から。
 */
export function fitView(box: THREE.Box3, fovDeg: number, aspect: number, from: THREE.Vector3 | null, fallbackDir: THREE.Vector3, elevDeg = 28): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(2, box.getSize(new THREE.Vector3()).length() / 2);
  const dir = new THREE.Vector3();
  if (from) dir.set(from.x - c.x, 0, from.z - c.z);
  if (dir.lengthSq() < 1) dir.set(fallbackDir.x, 0, fallbackDir.z);
  if (dir.lengthSq() < 1e-6) dir.set(0.6, 0, 0.8);
  dir.normalize();
  const el = elevDeg * DEG;
  const half = Math.min((fovDeg * DEG) / 2, Math.atan(Math.tan((fovDeg * DEG) / 2) * aspect));
  const d = (r / Math.sin(Math.max(0.1, half))) * 1.08;
  const pos = c.clone().addScaledVector(dir, Math.cos(el) * d);
  pos.y = c.y + Math.sin(el) * d;
  return { pos, target: c };
}

/**
 * ダブルクリックした点を、画面のまん中（＝次に回すときの軸）にする視点。向きと奥行きは変えず、平行にずらすだけ。
 * ずらした先が地面より下になるときは、地面の上（minY）まで持ち上げる。
 */
export function centerOn(pos: THREE.Vector3, forward: THREE.Vector3, hit: THREE.Vector3, minY: number): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const depth = Math.max(0.5, hit.clone().sub(pos).dot(forward));
  const p = hit.clone().addScaledVector(forward, -depth);
  if (p.y < minY) p.y = minY;
  return { pos: p, target: hit.clone() };
}

/** 決まりが場面について知りたいこと（Viewer・StudyScene が渡す） */
export interface OrbitEnv {
  /** 今の場面の大きさ。家がまだ無ければ null（決まりは効かせない） */
  scope(): OrbitScope | null;
  /** その位置の地面の高さ */
  groundY(x: number, z: number): number;
  /** from から to へ動くと、建物の面を突き抜ける・面のすぐ手前まで入るか（調べられなければ省く） */
  blocked?(from: THREE.Vector3, to: THREE.Vector3): boolean;
  /**
   * その視点で、家・敷地の何かが画面のまん中あたりに写っているか（家の箱の中・すぐそばにいて、空や遠くだけを見ていないか）。
   * 箱での判定は、箱の中にいるといつも「写っている」になるので、形そのものへ視線を飛ばして確かめる（調べられなければ省く）
   */
  sees?(pos: THREE.Vector3, quat: THREE.Quaternion): boolean;
  /** 見上げの上限を場面で変える（輪切り模型は上からのぞき込むだけ）。省けば ORBIT_RULES.maxPolar */
  maxPolar?(): number;
}

type ControlsLike = { target: THREE.Vector3; minPolarAngle: number; maxPolarAngle: number; enabled?: boolean; update(deltaTime?: number | null): boolean };

/**
 * 回転・移動の操作（OrbitControls）に、上の決まりを効かせる。
 * install() で controls.update() を包む（update の前に beforeUpdate()、後に afterUpdate(update の返り値)）。
 * OrbitControls は、毎コマの update のほかに、マウス・指が動くたびに自分でも update() を呼ぶので、
 * どこから呼ばれても同じ決まりが効くように、update そのものを包む。
 * 決まりが効くのは、人が操作している間（と、手を離したあとの慣性の間）だけ。構図の適用・撮影・自動の動きには触らない。
 */
export class OrbitGuide {
  /** 今回の回転の軸（null = 視線の先の点のまま） */
  pivot: THREE.Vector3 | null = null;
  /** 軸の印を出すか: 軸が決まっていて、実際に回し始めた */
  rotating = false;
  private pressed = false;
  /** 人が操作した視点のまま（手を離したあとの慣性の間も含む）。構図の切り替えなどがカメラを置き直すまで続く */
  private engaged = false;
  private armed = false;
  private p0 = new THREE.Vector3();
  private t0 = new THREE.Vector3();
  private q0 = new THREE.Quaternion();
  /** 前のコマの終わりの姿勢（手を離したあと、ほかの仕組みがカメラを動かしたら決まりを解く） */
  private last: { p: THREE.Vector3; t: THREE.Vector3; q: THREE.Quaternion } | null = null;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: ControlsLike,
    private env: OrbitEnv,
  ) {}

  /** controls.update() を包む。以後、update() の返り値は「実際にカメラが動いたか」になる */
  install(): this {
    const raw = this.controls.update.bind(this.controls);
    let busy = false;
    this.controls.update = (dt?: number | null) => {
      if (busy) return raw(dt);
      busy = true;
      try {
        this.beforeUpdate();
        return this.afterUpdate(raw(dt));
      } finally {
        busy = false;
      }
    };
    return this;
  }

  /** 操作の始まり（OrbitControls の start） */
  gestureStart() {
    this.pressed = true;
    this.engaged = true;
    this.pivot = null;
    this.rotating = false;
    this.sync();
  }

  /** 操作の終わり（OrbitControls の end）。慣性で動いている間も決まりは効かせ続ける */
  gestureEnd() {
    this.pressed = false;
    this.rotating = false;
  }

  /** プログラムが視点を決めた（構図・飛行）: 軸と制限を解く */
  release() {
    this.pressed = false;
    this.rotating = false;
    this.pivot = null;
    this.engaged = false;
  }

  /**
   * 回し始め: 押した所（hit。何も無ければ null）から軸を決める。
   * 'lost' = 押した所に何も無く、家も画面に無い（迷子）: 軸は決めない。呼び出し側で全体の視点へ戻す
   */
  beginRotate(hit: THREE.Vector3 | null): 'pivot' | 'home' | 'lost' | 'none' {
    const sc = this.env.scope();
    this.rotating = false;
    if (!sc) {
      this.pivot = hit ? hit.clone() : null;
      return hit ? 'pivot' : 'none';
    }
    const houseInView = boxInView(sc.house, this.camera.position, this.camera.quaternion, this.camera.fov, this.camera.aspect, 1);
    const p = choosePivot(hit, sc, { pos: this.camera.position, houseInView });
    if (p.home && !houseInView) {
      this.pivot = null;
      return 'lost';
    }
    this.pivot = p.point;
    return p.home ? 'home' : 'pivot';
  }

  /** 呼び出し側が、操作の一部として自分でカメラを動かした（ホイールの寄り引き・地面より上へ戻す・軸の奥行きへの置き直し）あとに呼ぶ: その動きは「ほかの仕組みが置き直した」に数えない */
  sync() {
    if (!this.last) this.last = { p: new THREE.Vector3(), t: new THREE.Vector3(), q: new THREE.Quaternion() };
    this.last.p.copy(this.camera.position);
    this.last.t.copy(this.controls.target);
    this.last.q.copy(this.camera.quaternion);
  }

  /** 1 コマの前: 今の姿勢を覚え、上下に回せる範囲を決める */
  beforeUpdate() {
    // 構図の切り替えなど、ほかの仕組みがカメラを置き直したら、そこで決まりを解く（置いた構図をそのまま保つ。真上からの構図など）。
    // 呼び出し側が自分で動かした分（軸の奥行きへの置き直し・寄り引き）は、sync() で知らせてもらう
    if (this.engaged && this.last) {
      const cam = this.camera;
      if (cam.position.distanceToSquared(this.last.p) > 1e-10 || this.controls.target.distanceToSquared(this.last.t) > 1e-10 || 1 - Math.abs(this.last.q.dot(cam.quaternion)) > 1e-12) this.release();
    }
    // ほかの道具がカメラ操作を止めている間（物を掴んで動かす・その場の見回し・方位の輪）は、決まりも休む
    this.armed = (this.pressed || this.engaged) && this.controls.enabled !== false;
    if (!this.armed) {
      // 操作していない間は制限しない（真上からの構図・見上げの構図を、そのまま保つ）
      this.controls.minPolarAngle = 0;
      this.controls.maxPolarAngle = Math.PI;
      return;
    }
    const cam = this.camera;
    this.p0.copy(cam.position);
    this.t0.copy(this.controls.target);
    this.q0.copy(cam.quaternion);
    const polar = orbitPolar(cam.position, this.controls.target);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const minY = this.env.groundY(cam.position.x, cam.position.z) + ORBIT_RULES.groundClearance;
    this.controls.minPolarAngle = Math.min(polar, ORBIT_RULES.minPolar);
    this.controls.maxPolarAngle = maxPolarAboveGround(cam.position, right, polar, this.pivot ?? this.controls.target, minY, this.env.maxPolar?.() ?? ORBIT_RULES.maxPolar);
  }

  /**
   * 1 コマの後: 軸のまわりの回転に直し、壁の中・画面の外へ出る動きを止める。
   * moved = controls.update() の返り値。返り値 = このコマで実際にカメラが動いたか
   * （止めた動きを controls が次のコマでやり直すと、controls は「動いていない」と答えるので、操作中は自分で見比べる）
   */
  afterUpdate(moved: boolean): boolean {
    if (!this.armed) {
      this.sync();
      return moved;
    }
    this.apply();
    const cam = this.camera;
    const real = cam.position.distanceToSquared(this.p0) > 1e-10 || 1 - Math.abs(this.q0.dot(cam.quaternion)) > 1e-12 || this.controls.target.distanceToSquared(this.t0) > 1e-10;
    this.sync();
    return real;
  }

  private apply() {
    const cam = this.camera;
    const tgt = this.controls.target;
    // 向きが変わったか（寄る・ずらすだけのコマでも、向きの計算し直しでごくわずかに動くので、その分は数えない）
    const rotated = 1 - Math.abs(this.q0.dot(cam.quaternion)) > 1e-10;
    const sc = this.env.scope();
    if (rotated) {
      if (this.pivot) {
        const d = pivotShift(this.pivot, tgt, this.q0, cam.quaternion);
        cam.position.add(d);
        tgt.add(d);
        if (this.pressed) this.rotating = true;
      }
      if (this.env.blocked?.(this.p0, cam.position) || (sc && entersHouse(sc, this.p0, cam.position))) {
        // 軸のまわりに回ると壁に当たる・家の中へ入る: その場で向きだけ変える（壁のすぐ前で回したときに、動かなくならないように）
        tgt.sub(cam.position).add(this.p0);
        cam.position.copy(this.p0);
        this.rotating = false;
      }
      if (sc && this.inSight(sc, this.p0, this.q0, ORBIT_RULES.keepSlack) && !this.inSight(sc, cam.position, cam.quaternion)) {
        // 家を見失う回し方: 軸を家のまん中へ引き戻して、同じだけ回す（家は画面の同じ所に留まり、遠ざかりもしない）。
        // それもできない（地面に潜る・壁に当たる）ときは、家がまん中あたりに残るところまで横へ引き戻す。
        // どちらもできない（空だけを見上げる など）ときは、その 1 コマを取り消す
        if (!this.turnAboutHome(sc) && !this.slideBack(sc)) this.restore();
      }
      return;
    }
    const d = cam.position.clone().sub(this.p0);
    if (d.lengthSq() < 1e-12) return;
    // 引く動き（後ろへ下がる）では、カメラの高さを下げない（見上げたまま引くと、地面まで沈んでいく）
    const lift = backLift(d, cam.quaternion);
    if (lift > 0) {
      cam.position.y += lift;
      tgt.y += lift;
      d.y += lift;
    }
    if (this.env.blocked?.(this.p0, cam.position) || (sc && entersHouse(sc, this.p0, cam.position))) {
      this.restore();
      return;
    }
    if (!sc) return;
    const s = allowedMove(this.p0, d, cam.quaternion, cam.fov, cam.aspect, sc);
    if (s < 1) {
      const dt = tgt.clone().sub(this.t0);
      cam.position.copy(this.p0).addScaledVector(d, s);
      tgt.copy(this.t0).addScaledVector(dt, s);
    }
  }

  /** このコマの回転を、家のまん中を軸にした回転に置き換える。できたら、残りの操作も家のまん中が軸 */
  private turnAboutHome(sc: OrbitScope): boolean {
    const cam = this.camera;
    const home = homePivot(sc);
    const dq = cam.quaternion.clone().multiply(this.q0.clone().invert());
    const pos = this.p0.clone().sub(home).applyQuaternion(dq).add(home);
    const tgt = this.t0.clone().sub(home).applyQuaternion(dq).add(home);
    if (!this.inSight(sc, pos, cam.quaternion)) {
      // 家のまん中は画面の同じ所に留まるが、家の向きが変わって端がまん中あたりから外れた: その分だけ横へ寄せる
      const back = pullBack(sc, pos, cam.quaternion, cam.fov, cam.aspect);
      if (!back) return false;
      pos.add(back);
      tgt.add(back);
      if (!this.inSight(sc, pos, cam.quaternion)) return false;
    }
    const minY = this.env.groundY(pos.x, pos.z) + ORBIT_RULES.groundClearance;
    if (pos.y < minY && pos.y < this.p0.y) return false;
    if (this.env.blocked?.(this.p0, pos) || entersHouse(sc, this.p0, pos)) return false;
    this.controls.target.copy(tgt);
    cam.position.copy(pos);
    if (this.pivot) this.pivot = home;
    return true;
  }

  /** 家が画面のまん中あたりに残るところまで、画面に平行に引き戻す */
  private slideBack(sc: OrbitScope): boolean {
    const cam = this.camera;
    const back = pullBack(sc, cam.position, cam.quaternion, cam.fov, cam.aspect);
    if (!back) return false;
    const to = cam.position.clone().add(back);
    if (this.env.blocked?.(cam.position, to) || entersHouse(sc, cam.position, to) || !this.inSight(sc, to, cam.quaternion)) return false;
    cam.position.copy(to);
    this.controls.target.add(back);
    return true;
  }

  /** ホイール・ボタンの寄り引き（Viewer が自前で動かす分）に、同じ決まりを当てる。返り値 = 動かしてよい割合 */
  limitMove(d: THREE.Vector3): number {
    const sc = this.env.scope();
    if (!sc) return 1;
    return allowedMove(this.camera.position, d, this.camera.quaternion, this.camera.fov, this.camera.aspect, sc, 'zoom');
  }

  /** 家が画面のまん中あたりに写っているか（箱での判定＋形そのものへの視線） */
  private inSight(sc: OrbitScope, pos: THREE.Vector3, quat: THREE.Quaternion, slack = 0): boolean {
    const keep = keepOf(sc, 'move');
    return boxInView(keep.box, pos, quat, this.camera.fov, this.camera.aspect, keep.shrink + slack) && (this.env.sees?.(pos, quat) ?? true);
  }

  private restore() {
    this.camera.position.copy(this.p0);
    this.camera.quaternion.copy(this.q0);
    this.controls.target.copy(this.t0);
  }
}
