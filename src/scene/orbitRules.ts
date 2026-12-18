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
  /**
   * 見上げの上限（軸が高い所にあり、カメラがその下へ回り込むとき）: 視線は水平より 25° 上まで。
   * 人が道から家を見上げる角度まで。それより上は、壁の近くで回したときに空と軒先だけの絵になり、そこから抜け出しにくい
   */
  maxPolar: 115 * DEG,
  /** カメラは地面からこの高さより下へ行かない (m) */
  groundClearance: 0.25,
  /** 敷地の外でも、この距離までは押した所を軸にする (m)。前の道路・隣地の際まで */
  pivotReach: 4,
  /** 回す・ずらすとき、家を包む箱のどこかが画面のまん中（中央 25%）に掛かるようにする。家が画面の隅へ追いやられない */
  keepCenter: 0.25,
  /**
   * 家の全体を眺めているとき（家のまん中が画面の中央 40% にある）は、回しても・ずらしても、そのままに保つ。
   * 箱の角が画面のまん中に掛かるだけでは、家が端で切れた絵・隅に小さく残るだけの絵になる
   */
  centerKeep: 0.4,
  /** 周辺の街並みまで見る画面（日照）での、建物のまん中を残す範囲（画面の中央 50%。まわりの家・影の落ちる先も広く入る） */
  centerKeepWide: 0.5,
  /** 家のすぐそばにいるとき、まん中あたりへ飛ばす視線のうち、形に当たっていてほしい割合（これより少ない = 画面の片側の 1 列ぶんほどしか写っていないと、壁の端と空だけの絵） */
  sightShare: 0.5,
  /** 家の形そのものが写っているかを確かめる範囲（画面の中央 45%）。OrbitEnv.sees */
  sightSpread: 0.45,
  /** 輪切り模型は、いつも上からのぞき込む（水平より 28° 以上見下ろす）。それより寝かせると、床と家具が見えず、模型が壁の切り口の帯になる */
  maxPolarModel: 62 * DEG,
  /**
   * 日照だけのツール（影を上から見る画面）は、水平より 12° 以上見下ろす。地面すれすれまで下げると、
   * 周辺の建物の壁で画面が埋まり、計画の建物がどれか分からなくなる
   */
  maxPolarSun: 78 * DEG,
  /**
   * 日照だけのツールでは、カメラは建物のまん中から見て水平より 10° 以上高い所に居る（minElev）。
   * 見下ろしの角度だけでは、建物を画面の上のほうに置いたまま低い所へ回り込めて、手前の建物の壁で画面が埋まる
   */
  minElevSun: 10 * DEG,
  /**
   * 見下ろしがこれより急なとき（真上に近い向き）は、敷地の地面を「家が写っている」に数えない（家の形だけを数える）。
   * 目の高さで庭を眺めるのは良い絵だが、真上に近い向きで地面だけを見ると、芝・舗装の模様だけの絵になる
   */
  steepLook: 45 * DEG,
  /** 引くとき、家が画面のまん中から外れていたら家のほうへ向け直す速さ（家までの距離ぶん引くと、残りの角度のこの倍。steerHome） */
  steerRate: 1.5,
  /** 周辺の街並みまで見る画面（日照）で引くとき、1 コマに向け直す割合の下限（残りの角度のうち） */
  steerWide: 0.25,
  /** 室内でその場を見回すときの、見上げ・見下ろしの限界。これより上は天井だけ、下は足元の床だけの絵になる */
  lookUp: 30 * DEG,
  lookDown: 40 * DEG,
  /** 回しても家を見失うだけで動けないコマがこれだけ続いたら、全体の見える所へ戻す（固まったままにしない） */
  stuckFrames: 18,
  /**
   * 動けないコマが続いても全体へ戻さない段（keepLevel。2 = 家が画面のまん中あたりに掛かっている）。
   * 家がちゃんと写っている絵で限界に当たっているだけなら、そこで止まる（壁の端と空だけの絵のまま動けないときだけ戻す）
   */
  framedLevel: 2,
  /**
   * 「動かす前は画面に残っていた」と見なす幅（画面の割合）。限界で止まった視点は、計算の誤差でごくわずかに限界の外へ出ることがある。
   * そこを「もう外れている」と見なすと、次の操作から決まりが効かなくなり、家が画面から出ていく
   */
  keepSlack: 0.04,
  /** 寄るときは家と敷地が、周辺の街並みまで見る画面では計画の建物が、画面の中央 85% に残ればよい */
  viewShrink: 0.85,
  /** 引ける限界: 家の大きさ（外接する球の半径）の何倍まで離れられるか。家が点になる手前 */
  maxDistanceFactor: 6,
  /** 周辺の街並みまで見る画面（日照）での倍率 */
  maxDistanceFactorWide: 30,
  /**
   * 周辺の街並みまで見る画面（日照）で、建物（を包む箱）からカメラまでに残す距離 (m)。これより近くへは寄れない・回り込めない・ずらせない。
   * 日照は、建物と影を外から眺める画面。壁・屋根のすぐそばまで寄ると、屋根の板だけ・壁の塗りだけの絵になる
   */
  wideStandOff: 6,
  /** 周辺の街並みまで見る画面で、軸・画面に残す範囲を家のまわりへ広げる幅 (m) */
  wideMargin: 90,
  /** 寄るとき、面の手前に残す距離 (m)。これより近いと面が欠けて向こうが透ける */
  surfaceClear: 0.35,
  /**
   * 外から寄るときに、壁・屋根の手前に残す距離 (m)。0.35m まで寄ると、壁の塗りだけ・屋根の板だけの絵になる。
   * ここからさらに寄ると、壁・窓の向こうの部屋へ抜ける
   */
  outsideClear: 1.5,
  /**
   * 外から寄るとき、いちばん多く写る 1 枚の面（同じ平面の壁・屋根）が画面に占める割合の上限。これを超える所までは寄らない（faceClear）。
   * 目の高さで壁へまっすぐ寄ると、1.5m 手前では画面が壁の塗りだけになる。地面・空・窓・角が 3 割ほど写っている所で止まり、さらに寄ると向こうの部屋へ抜ける
   * （幅 10m ほどの平らな壁へ目の高さで寄るときは、壁の 7〜8m 手前。窓・玄関のくぼみ・角があれば、もっと近くまで）
   */
  oneFace: 0.7,
  /**
   * 外の狭い所（屋根の下のバルコニー・ポーチ）で見回すときの、1 枚の面（手すり壁・壁）の割合の上限（lookAllowed）。
   * 狭い所では壁が近くにあるので、外から寄るとき（oneFace）より緩くする（壁だけ・手すり壁だけの向きは止める）
   */
  lookFace: 0.8,
  /**
   * 「1 枚の面」に数える幅: 向きがこの角度以内で、面からこの距離 (m) 以内の所。外壁の継ぎ目・水切り・窓台のような
   * わずかな段差は同じ 1 枚の壁に数える（別の面に数えると、壁だけの絵を「いろいろ写っている」と見誤る）
   */
  planeAngle: 12 * DEG,
  planeGap: 0.4,
  /** 壁の向こうへ抜けるとき、降りる先に要る奥行き (m)。物入れ・壁の中の隙間のような狭い所には降りない（その先の部屋へ） */
  landingRoom: 1.8,
  /** 壁の向こうへ抜けるとき、降りてよい部屋の広さ (㎡)。これより狭い部屋（物入れ・トイレ）は、入っても壁しか見えない */
  landingArea: 4,
  /** 壁の向こうへ抜けて降りるとき、まわりの壁から離す距離 (m)。壁際・隅に降りると、見回しても壁の塗りだけの絵が続く。狭い所では壁と壁のまん中 */
  landingSide: 0.9,
  /**
   * 外で、地面を近くから見下ろさない: 画面のまん中の視線が地面に当たるまでの距離を、この長さ (m) より短くしない。
   * 低いカメラ（地面すれすれ）は水平に近い向きまで、目の高さ 1.6m で見下ろし 24° まで、4m より高ければ真上の手前まで。
   * 屋根の上・バルコニーの上では、その面からの高さで数える。
   * 地面すれすれから真下を見ると舗装と壁の付け根だけ、屋根のすぐ上から見下ろすと屋根の板だけの絵になる
   */
  groundLook: 4,
  /**
   * 家のすぐそば（家を包む箱からこの距離より近く。m）で回すときは、家のまん中を軸にしても、箱に今より近づかない:
   * 今の距離を保って家のまわりを滑る（holdOff）。壁ぎわで回すと、家のまん中のまわりの円が家の箱に入り、
   * どの回し方も止められて固まり、しばらくすると前触れなく全体の眺めへ飛んでいた
   */
  nearHold: 3,
  /** 外から回す・ずらすとき、屋根（家を包む箱の上の面）のすぐ上、この高さまでへは回り込まない (m) */
  roofClear: 3,
  /**
   * 外の狭い所（屋根の下のバルコニー・ポーチ）でその場を見回すとき、空が画面に占める割合の上限。
   * これを超える向き（見上げて空だけ）へは回らない。手すり壁・壁だけの向きは lookFace で止める（lookAllowed）
   */
  skyMost: 0.6,
  /**
   * 庭木の樹冠を包む箱の高さ（樹冠の半径の何倍。根元の地面から）。家の形が写っているかを数えるとき、樹冠の向こうは写っていない扱いにする（crownBox）。
   * 木の高さは樹冠の半径の 3.3〜3.8 倍（landscape.ts の addTree）。根元の幹だけの所は数えない
   */
  crownLow: 1.2,
  crownTop: 3.6,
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
  /** 家の箱からカメラまでに残す距離 (m)。0 = 決まり無し（面の手前で止まる決まりだけ） */
  standOff: number;
  /** 家のまん中から見たカメラの高さの角度の下限 (rad)。省けば決まり無し（日照だけのツールで使う。tooLow） */
  minElev?: number;
}

/** 点が画面（の中央 shrink の範囲）に入っているか */
export function pointInView(pt: THREE.Vector3, pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number, shrink = 1): boolean {
  const v = pt.clone().sub(pos).applyQuaternion(quat.clone().invert());
  const t = Math.tan((fovDeg * DEG) / 2) * shrink;
  return -v.z > 0.05 && Math.abs(v.x) <= t * aspect * -v.z && Math.abs(v.y) <= t * -v.z;
}

/**
 * 家がどのくらい画面に残っているか（keepLevel）。0・1・2・3 の段。
 * 周辺の街並みまで見る画面（日照）で建物がまん中から外れているときは、2 と 3 の間の数（まん中に近いほど大きい）
 */
export type KeepLevel = number;

/**
 * 点が画面のまん中からどのくらい外れているか（0 = まん中、1 = 画面の縁、1 より大きい = 画面の外。カメラの後ろは Infinity）。
 * 横・縦のうち、大きく外れているほう
 */
export function offCenter(pt: THREE.Vector3, pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number): number {
  const v = pt.clone().sub(pos).applyQuaternion(quat.clone().invert());
  if (-v.z <= 0.05) return Infinity;
  const t = Math.tan((fovDeg * DEG) / 2);
  return Math.max(Math.abs(v.x) / (t * aspect * -v.z), Math.abs(v.y) / (t * -v.z));
}

/**
 * その視点で、家がどのくらい画面に残っているか。動かす前の段を、動かした後も保つ（allowedMove・OrbitGuide）。
 *  3 = 家の全体を眺めている: 2 に加えて、家のまん中が画面の中央（centerKeep。周辺まで見る画面では centerKeepWide）にある
 *  2 = 家が画面のまん中あたり（中央 25%）に掛かっている（寄って見ているときは、家のまん中は画面の外でもよい）
 *  1 = 家が画面のどこか（中央 85%）に掛かっている
 *  0 = 画面に無い
 * 寄る・引く（kind 'zoom'）は、カーソルの方へ進むので家のまん中が画面の中で動く。ふつうの画面では:
 *  3 = 家が画面のまん中あたり（中央 25%）に掛かっている／2 = 家が画面のどこか（中央 85%）に掛かっている／
 *  1 = 家は無いが、敷地が画面にある（家を背にして庭・駐車場へ寄れる）／0 = どちらも無い。
 *  家がまん中あたりに写っているあいだは、寄っても家をまん中あたりから出さない（真上から庭へ寄りきって、芝と舗装だけの絵にしない。
 *  端に壁の付け根が細く残るだけ、も同じ）。引くときは、家が画面に残っていればよい（allowedMove）
 *
 * 周辺の街並みまで見る画面（日照）は、回す・ずらす・寄る・引くのどれも同じ決まり（操作の順で抜け道ができないように。
 * 寄るときだけ「画面のまん中が建物に当たっていればよい」と緩めると、寄ったあとの回す・ずらすで建物が端へ出ていく）:
 *  3 = 建物のまん中が画面の中央 50% にある
 *  2〜3 = 建物は画面のどこかにあるが、まん中から外れている（置いた構図など）。まん中に近いほど大きい数
 *        （段を保つ = それ以上は外へ出せない。まん中へ戻す向きにだけ動かせる）
 *  0 = 画面に無い
 * 建物に近づきすぎない決まり（tooClose。建物の 6m 手前まで）と合わせて、建物はいつも画面のまん中あたりに、まとまって写る
 */
export function keepLevel(scope: OrbitScope, kind: 'move' | 'zoom', pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number, slack = 0): KeepLevel {
  const zoom = kind === 'zoom';
  const houseSeen = boxInView(scope.house, pos, quat, fovDeg, aspect, ORBIT_RULES.viewShrink + slack);
  if (scope.wide) {
    if (!houseSeen) return 0;
    const home = homePivot(scope);
    if (pointInView(home, pos, quat, fovDeg, aspect, ORBIT_RULES.centerKeepWide + slack)) return 3;
    // 限界で止まった視点（slack を付けて数える「動かす前」）は、計算の誤差ぶんだけ甘く見る
    return 2 + 0.99 / (1 + offCenter(home, pos, quat, fovDeg, aspect)) - (slack > 0 ? 1e-7 : 0);
  }
  if (zoom) {
    if (!houseSeen) return boxInView(scope.focus, pos, quat, fovDeg, aspect, ORBIT_RULES.viewShrink + slack) ? 1 : 0;
    return boxInView(scope.house, pos, quat, fovDeg, aspect, ORBIT_RULES.keepCenter + slack) ? 3 : 2;
  }
  if (!houseSeen) return 0;
  if (!boxInView(scope.house, pos, quat, fovDeg, aspect, ORBIT_RULES.keepCenter + slack)) return 1;
  return pointInView(homePivot(scope), pos, quat, fovDeg, aspect, ORBIT_RULES.centerKeep + slack) ? 3 : 2;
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
  return { house: house.clone(), focus, pivotReach: ORBIT_RULES.pivotReach, maxDistance: r * (wide ? ORBIT_RULES.maxDistanceFactorWide : ORBIT_RULES.maxDistanceFactor), wide, standOff: wide ? ORBIT_RULES.wideStandOff : 0 };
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

/**
 * p0 から p1 への動きが、家に近づきすぎるか（scope.standOff。周辺まで見る画面だけ）。
 * すでに近くに居るとき（置いた構図）は、それ以上近づく動きだけを止める（離れる動きは止めない）
 */
export function tooClose(scope: OrbitScope, p0: THREE.Vector3, p1: THREE.Vector3): boolean {
  if (!(scope.standOff > 0)) return false;
  const n = scope.house.distanceToPoint(p1);
  return n < scope.standOff && n < scope.house.distanceToPoint(p0) - 1e-6;
}

/** 家のまん中から見た、カメラの高さの角度（水平が 0、真上が 90°） */
export function elevationFromHome(scope: OrbitScope, p: THREE.Vector3): number {
  const c = homePivot(scope);
  return Math.atan2(p.y - c.y, Math.hypot(p.x - c.x, p.z - c.z));
}

/**
 * p0 から p1 への動きが、家を見上げるほど低い所へ下がるか（scope.minElev。日照だけのツール）。
 * すでに低い所に居るときは、それ以上下がる動きだけを止める
 */
export function tooLow(scope: OrbitScope, p0: THREE.Vector3, p1: THREE.Vector3): boolean {
  if (!scope.minElev) return false;
  const e = elevationFromHome(scope, p1);
  return e < scope.minElev && e < elevationFromHome(scope, p0) - 1e-6;
}

/**
 * 家に近づきすぎる動き（tooClose）を、家からの距離を保つ動きに直すための平行移動（p1 に足す）。
 * 動かす前の距離（hold より遠ければ hold。省けば standOff）まで、from（家のまん中）から p1 へ向かう線に沿って押し戻す
 * = 家のまわりを、距離を保って滑る。家のまん中は画面の同じ所に留まる。
 * 近づきすぎていなければ 0。押し戻せないときは null
 */
export function holdOff(scope: OrbitScope, p0: THREE.Vector3, p1: THREE.Vector3, from: THREE.Vector3, hold: number = scope.standOff): THREE.Vector3 | null {
  const keep = Math.min(hold, scope.house.distanceToPoint(p0));
  if (!(keep > 0) || scope.house.distanceToPoint(p1) >= keep - 1e-6) return new THREE.Vector3();
  const u = p1.clone().sub(from);
  if (u.lengthSq() < 1e-6) return null;
  u.normalize();
  const p = p1.clone();
  // 線に沿って少しずつ離れる（箱からの距離は、進んだ分より多くは増えないので、行き過ぎない）
  for (let i = 0; i < 24; i++) {
    const g = scope.house.distanceToPoint(p);
    if (g >= keep - 1e-6) return p.sub(p1);
    p.addScaledVector(u, keep - g);
  }
  return scope.house.distanceToPoint(p) >= keep - 1e-3 ? p.sub(p1) : null;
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
 *  - 周辺まで見る画面では、家に近づきすぎる手前まで（tooClose）
 */
export function allowedMove(
  p0: THREE.Vector3,
  d: THREE.Vector3,
  quat: THREE.Quaternion,
  fovDeg: number,
  aspect: number,
  scope: OrbitScope,
  kind: 'move' | 'zoom' = 'move',
  /** 段の数え方を差し替える（OrbitGuide は、形そのものへの視線も合わせて数える）。省けば keepLevel */
  levelAt: (pos: THREE.Vector3, slack: number) => number = (pos, slack) => keepLevel(scope, kind, pos, quat, fovDeg, aspect, slack),
): number {
  const c = homePivot(scope);
  const dist0 = p0.distanceTo(c);
  const level0 = levelAt(p0, ORBIT_RULES.keepSlack);
  const p = new THREE.Vector3();
  // 周辺まで見る画面:
  //  - 引く動き（建物から遠ざかる寄り引き）は、建物のまん中の決まりでは止めない。引けば全体が見える。止めると抜け出せない
  //    （引いたあと、建物がまん中から外れていたら steerHome が建物のほうへ向け直す）
  //  - 建物のまん中が画面のまん中からそれ以上は外れない動きは、いつも通す（限界ちょうどで止まった視点から、
  //    建物のまん中へ向かって寄る・建物を軸に回す動きが、計算の誤差で止まらないように）
  const off0 = scope.wide ? offCenter(c, p0, quat, fovDeg, aspect) : 0;
  const free = (at: THREE.Vector3) => scope.wide && ((kind === 'zoom' && at.distanceTo(c) > dist0) || offCenter(c, at, quat, fovDeg, aspect) <= off0 + 1e-6);
  return allowedFraction((s) => {
    p.copy(p0).addScaledVector(d, s);
    if (s > 0 && (tooClose(scope, p0, p) || tooLow(scope, p0, p))) return false;
    // ふつうの画面で引くとき（家から遠ざかる）は、家が画面に残っていればよい（まん中あたりから外れても、引くのは止めない）
    const need = !scope.wide && kind === 'zoom' && p.distanceTo(c) > dist0 ? Math.min(level0, 2) : level0;
    if (need > 0 && s > 0 && levelAt(p, 0) < need && !free(p)) return false;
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
  // 屋根のすぐ上（roofClear まで）も「中」に数える: 軒先を軸に回して屋根の上すれすれへ回り込むと、屋根の面と空だけの絵になる
  const box = scope.house.clone();
  box.max.y += ORBIT_RULES.roofClear;
  return !box.containsPoint(p0) && box.containsPoint(p1);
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
 * 家のまん中が画面のまん中に来る向きへ、家が掛かるところ（need = 求める段。keepLevel）までの最小の分だけ。家が真後ろにあって引き戻せないときは null
 */
export function pullBack(scope: OrbitScope, pos: THREE.Vector3, quat: THREE.Quaternion, fovDeg: number, aspect: number, need: number = 2): THREE.Vector3 | null {
  const kept = (at: THREE.Vector3) => keepLevel(scope, 'move', at, quat, fovDeg, aspect) >= need;
  if (kept(pos)) return new THREE.Vector3();
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  const rel = homePivot(scope).sub(pos);
  const depth = rel.dot(fwd);
  if (depth < 0.5) return null;
  const lateral = rel.addScaledVector(fwd, -depth);
  // まず横へだけ（カメラの高さを変えない）。それで戻らないとき（上下に外れている）は、上下も含めて
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);
  const p = new THREE.Vector3();
  for (const move of [right.multiplyScalar(lateral.dot(right)), lateral]) {
    const ok = (k: number) => kept(p.copy(pos).addScaledVector(move, k));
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
 * 壁の厚み・サッシ・ガラスのような薄い層を 3 枚まで越え、その先にカメラの居場所（space 以上の空き。省けば clear の 2 倍）がある所に降りる。
 * 面の中・面のすぐ裏では止まらない（面が欠けて見える）。
 */
export function passLanding(gaps: number[], clear: number = ORBIT_RULES.surfaceClear, space: number = clear * 2): number | null {
  let off = 0;
  for (let i = 0; i < 4; i++) {
    const g = gaps[i];
    if (g === undefined || g >= space) return off + clear;
    off += g;
  }
  return null;
}

/**
 * 壁の向こうへ抜けて降りた所を、壁際・隅から離すための、1 つの向きに沿った動き (m。+ で前へ)。
 * ahead = その向きの壁までの距離、behind = 逆向きの壁までの距離（壁が無ければ null）。
 * どちらの壁からも want 以上離れる所へ。狭くて離れきれないときは、壁と壁のまん中へ
 */
export function awayFromWalls(ahead: number | null, behind: number | null, want: number = ORBIT_RULES.landingSide): number {
  const a = ahead ?? Infinity;
  const b = behind ?? Infinity;
  if (a >= want && b >= want) return 0;
  if (a + b <= want * 2) return (a - b) / 2;
  return a < want ? a - want : want - b;
}

/** 壁の向こうへ抜けて降りてよい部屋か（広さ ㎡）。物入れ・トイレのような狭い部屋には降りない（壁しか見えない） */
export function canLand(area: number): boolean {
  return area >= ORBIT_RULES.landingArea;
}

/**
 * 寄るときに、面の手前に残す距離 (m): 外からは壁・屋根の 1.5m 手前、室内・輪切り模型は 0.35m 手前。
 * （周辺まで見る画面で計画の建物に近づきすぎない決まりは、面ではなく建物を包む箱からの距離で数える。tooClose）
 */
export function zoomClear(insideOrModel: boolean): number {
  return insideOrModel ? ORBIT_RULES.surfaceClear : ORBIT_RULES.outsideClear;
}

/**
 * 外から面へ寄るとき、面の手前に残す距離 (m)。clear（1.5m）まで寄っても、1 つの面が画面の oneFace 以上になる所までは寄らない。
 * fill(dist) = 面から dist の所（向きはそのまま）で、いちばん多く写る 1 枚の面の割合（0〜1）。面から離れるほど小さい。
 * 今いる所（depth）ですでに超えていれば depth（もう寄らない。壁の向こうへ抜けられるなら、次のひと押しで抜ける）
 */
export function faceClear(depth: number, clear: number, fill: (dist: number) => number): number {
  if (depth <= clear || fill(clear) < ORBIT_RULES.oneFace) return clear;
  if (fill(depth) >= ORBIT_RULES.oneFace) return depth;
  let lo = clear;
  let hi = depth;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    if (fill(mid) >= ORBIT_RULES.oneFace) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * 視線が当たった所（面の向き n・当たった点 p）のうち、いちばん大きい「ほぼ同じ 1 枚の面」（向きが planeAngle 以内・面から planeGap 以内）に
 * 当たった割合（total = 飛ばした視線の数。何にも当たらなかった視線も分母に入る）
 */
export function largestPlaneShare(hits: { n: THREE.Vector3; p: THREE.Vector3 }[], total: number): number {
  const cos = Math.cos(ORBIT_RULES.planeAngle);
  let most = 0;
  for (const a of hits) {
    const d = a.n.dot(a.p);
    let c = 0;
    for (const b of hits) if (a.n.dot(b.n) >= cos && Math.abs(a.n.dot(b.p) - d) <= ORBIT_RULES.planeGap) c++;
    if (c > most) most = c;
  }
  return total > 0 ? most / total : 0;
}

/** 庭木（t = 根元の位置と樹冠の半径 r）の樹冠を包む箱。g = 根元の地面の高さ */
export function crownBox(t: { x: number; z: number; r: number }, g: number): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(t.x - t.r, g + t.r * ORBIT_RULES.crownLow, t.z - t.r), new THREE.Vector3(t.x + t.r, g + t.r * ORBIT_RULES.crownTop, t.z + t.r));
}

/**
 * 視線が、dist (m) 先の面（家の形。無ければ Infinity）に届く前に、庭木の樹冠に当たるか（= その面は木に隠れて写っていない）。
 * カメラが樹冠の中にいる（木の下に立っている）ときは、その木では隠さない
 */
export function behindCrown(ray: THREE.Ray, crowns: THREE.Box3[], dist: number): boolean {
  const p = new THREE.Vector3();
  for (const b of crowns) {
    if (b.containsPoint(ray.origin)) continue;
    if (ray.intersectBox(b, p) && p.distanceTo(ray.origin) < dist) return true;
  }
  return false;
}

/** その場の見回しの絵の悪さ: 1 以上 = 1 枚の面（手すり壁・壁）が画面の lookFace 以上、または空が skyMost 以上 */
export function lookBadness(v: { face: number; sky: number }): number {
  return Math.max(v.face / ORBIT_RULES.lookFace, v.sky / ORBIT_RULES.skyMost);
}

/**
 * 外の狭い所（バルコニー・ポーチ）でその場を見回す 1 コマを通すか。手すり壁だけ・壁だけ・空だけの向き（lookBadness 1 以上）へは回らない。
 * 今すでにそうなら、それより悪くならない向き（抜け出す向き）だけ通す
 */
export function lookAllowed(before: { face: number; sky: number }, after: { face: number; sky: number }): boolean {
  const a = lookBadness(after);
  return a < 1 || a <= lookBadness(before) + 1e-6;
}

/** 室内でその場を見回すときの、見上げ・見下ろしの限界 */
export const ROOM_LOOK: { up: number; down: number } = { up: ORBIT_RULES.lookUp, down: ORBIT_RULES.lookDown };

/**
 * その場の見回しで、上下の向き（now。rad。+ が見上げ）を delta だけ変えた後の向き。限界（lim）で止まる。
 * 置いた構図がもっと上・下を向いていたら、その角度までは許す（押しただけで向きが跳ねない）
 */
export function lookPitch(now: number, delta: number, lim: { up: number; down: number } = ROOM_LOOK): number {
  return Math.max(Math.min(-lim.down, now), Math.min(Math.max(lim.up, now), now + delta));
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
  /** 面の手前に残す距離（省けば surfaceClear。外から寄るときは outsideClear） */
  clear?: number;
}

/**
 * ホイール 1 回ぶんの進む距離（+ で前へ、- で後ろへ）。notch < 0 が寄る。
 * 面までの距離に比例した一歩で進み、面の手前（surfaceClear）でいったん止まる。そこからさらに寄ると、
 * 外から見ているときは壁・窓の向こうの部屋へ抜ける（passTo）。室内・模型では止まったまま。
 * 室内で引くときは、後ろの壁の手前まで。
 */
export function wheelMove(notch: number, c: WheelContext): number {
  if (!notch) return 0;
  const clear = c.clear ?? ORBIT_RULES.surfaceClear;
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

/** 地面からの高さ h (m) のカメラに許す見下ろしの角度（rad。水平より下へ）。ORBIT_RULES.groundLook */
export function maxDownAt(h: number): number {
  return h >= ORBIT_RULES.groundLook ? Math.PI / 2 : Math.asin(Math.max(0, h) / ORBIT_RULES.groundLook);
}

/**
 * 見下ろしたまま地面へ寄っていく動き（高さ y のカメラが dy < 0 だけ下がる）を、どこまで進めてよいか（0〜1）。
 * down = 見下ろしの角度（rad）。その角度で地面を見下ろせる高さ（groundLook × sin down）より下へは降りない
 */
export function groundLookStop(y: number, dy: number, groundY: number, down: number): number {
  if (dy >= 0 || down <= 0) return 1;
  const lowest = groundY + Math.max(ORBIT_RULES.groundClearance, ORBIT_RULES.groundLook * Math.sin(Math.min(Math.PI / 2, down)));
  if (y + dy >= lowest) return 1;
  return y <= lowest ? 0 : (y - lowest) / -dy;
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
   * その視点で、家・敷地の形そのものが、画面のまん中あたり（spread = 画面の中央のどこまでを見るか。1 で画面の全体）に
   * どのくらい写っているか: 格子に並べた視線のうち、形に当たった割合（0〜1）。
   * 箱での判定は、箱の中・すぐそばにいるといつも「写っている」になるので、形そのものへ視線を飛ばして確かめる（調べられなければ省く）
   * houseOnly = 敷地の地面は数えない（家の形だけ。真上に近い向きで、芝・舗装だけの絵を「写っている」に数えないため）
   */
  sees?(pos: THREE.Vector3, quat: THREE.Quaternion, spread: number, houseOnly?: boolean): number;
  /** 見上げの上限を場面で変える（輪切り模型は上からのぞき込むだけ）。省けば ORBIT_RULES.maxPolar */
  maxPolar?(): number;
  /** いつも家（模型）のまん中を軸にする場面か（輪切り模型: 押した所を軸にすると、模型が遠くの薄い帯になるまで振り回される） */
  pivotHome?(): boolean;
  /** 地面を近くから見下ろさない決まり（groundLook）を効かせるか。省けば効かせる（輪切り模型は、模型の床へ寄って見下ろすので外す） */
  groundLook?(): boolean;
  /** 寄るときに、面の手前に残す距離（外からは outsideClear、室内・模型は surfaceClear）。省けば、突き抜けないだけ */
  clear?(): number;
  /**
   * その視点で、画面のまん中あたり（spread）の視線のうち、庭木の樹冠に先に当たる割合（0〜1。behindCrown）。
   * 寄るときに、木が画面いっぱいの絵にしない（省けば決まり無し）
   */
  hidden?(pos: THREE.Vector3, quat: THREE.Quaternion, spread: number): number;
  /**
   * その視点で、いちばん多く写っている 1 枚の面（同じ平面の壁・屋根）が画面に占める割合（0〜1。外から寄るときだけ。室内・模型では 0）。
   * 指 2 本で寄るときも、壁の塗りだけの絵にしない（faceClear と同じ oneFace）。省けば決まり無し
   */
  faceFill?(pos: THREE.Vector3, quat: THREE.Quaternion): number;
  /** その位置の真下にある面（屋根・バルコニー・床。無ければ地面）の高さ。groundLook の「地面」をこの面で数える（省けば groundY） */
  below?(pos: THREE.Vector3): number;
  /** プログラムがカメラを動かしている途中か（構図への移動・「全体を見る」）。その間は、押したままでも決まりを休む */
  busy?(): boolean;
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
  /** 押した所に何も無く、家も画面に無い（迷子）。動かし始めたら全体の見える所へ戻す */
  private lost = false;
  /** 回しても家を見失うだけで動けなかったコマ・家のすぐそばで家を見失ったまま回しているコマの数（続いたら全体の見える所へ戻す） */
  private stuck = 0;
  private rescue = false;
  private p0 = new THREE.Vector3();
  private t0 = new THREE.Vector3();
  private q0 = new THREE.Quaternion();
  /** このコマの回す前の絵で、いちばん多く写る 1 枚の面の割合（faceFill。回して壁だけの絵にしない） */
  private face0 = 0;
  /** 前のコマの終わりの姿勢（手を離したあと、ほかの仕組みがカメラを動かしたら決まりを解く） */
  private last: { p: THREE.Vector3; t: THREE.Vector3; q: THREE.Quaternion } | null = null;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: ControlsLike,
    private env: OrbitEnv,
  ) {}

  /** 人が動かした視点のままか（押している間と、手を離したあと。構図の切り替えなどがカメラを置き直すまで） */
  get active(): boolean {
    return this.pressed || this.engaged;
  }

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
    this.lost = false;
    this.stuck = 0;
    this.sync();
  }

  /** ホイール・ボタンで寄った／引いた（OrbitControls を通らない操作）: これも人が動かした視点 */
  engage() {
    this.engaged = true;
    this.sync();
  }

  /** 操作の終わり（OrbitControls の end）。慣性で動いている間も決まりは効かせ続ける */
  gestureEnd() {
    this.pressed = false;
    this.rotating = false;
    this.lost = false;
    this.stuck = 0;
  }

  /**
   * プログラムが視点を決めた（構図・飛行）: 軸と制限を解く。
   * 押したままのとき（迷子から全体へ戻している途中も指は離れていない）は、移動が終わったら（env.busy）決まりが効き直す
   */
  release() {
    this.rotating = false;
    this.pivot = null;
    this.engaged = false;
    this.lost = false;
    this.stuck = 0;
  }

  /**
   * 全体の見える所へ戻してほしいか（迷子のまま動かし始めた・回しても動けないコマが続いた）。
   * 呼び出し側が毎コマ確かめ、true なら「全体を見る」へ。1 回読むと消える
   */
  takeRescue(): boolean {
    const r = this.rescue;
    this.rescue = false;
    return r;
  }

  /**
   * 回し始め: 押した所（hit。何も無ければ null）から軸を決める。
   * 'lost' = 押した所に何も無く、家も画面に無い（迷子）: 軸は決めない。そのまま動かし始めたら takeRescue() が true になる
   * （押しただけでは絵を変えない）
   */
  beginRotate(hit: THREE.Vector3 | null): 'pivot' | 'home' | 'lost' | 'none' {
    const sc = this.env.scope();
    this.rotating = false;
    this.lost = false;
    if (!sc) {
      this.pivot = hit ? hit.clone() : null;
      return hit ? 'pivot' : 'none';
    }
    // 家が画面にあるか: 箱が掛かっていて、形そのもの（家・敷地の地面）もどこかに写っている
    const houseInView = boxInView(sc.house, this.camera.position, this.camera.quaternion, this.camera.fov, this.camera.aspect, 1) && !this.shapeGone(sc, this.camera.position, this.camera.quaternion, 1);
    // 壁ぎわ（家の箱の nearHold 以内の外）では、押した所ではなく家のまん中を軸にする: 目の前の壁の点のまわりを回ると、
    // カメラが壁へ寄りながら壁に沿う向きへ振られ、すぐに家を見失う限界に当たって固まる（しばらくすると全体の眺めへ飛んでいた）。
    // 家のまん中のまわりなら、距離を保って家のまわりを滑る（turnAboutHome・holdOff）
    const pos = this.camera.position;
    const close = !sc.wide && !sc.house.containsPoint(pos) && sc.house.distanceToPoint(pos) < ORBIT_RULES.nearHold;
    const p = this.env.pivotHome?.() || close ? { point: homePivot(sc), home: true } : choosePivot(hit, sc, { pos, houseInView });
    if (p.home && !houseInView) {
      this.pivot = null;
      this.lost = true;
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
    const cam = this.camera;
    const busy = this.env.busy?.() ?? false;
    // 構図の切り替えなど、ほかの仕組みがカメラを置き直したら、そこで決まりを解く（置いた構図をそのまま保つ。真上からの構図など）。
    // 呼び出し側が自分で動かした分（軸の奥行きへの置き直し・寄り引き）は、sync() で知らせてもらう
    if (this.engaged && this.last) {
      if (cam.position.distanceToSquared(this.last.p) > 1e-10 || this.controls.target.distanceToSquared(this.last.t) > 1e-10 || 1 - Math.abs(this.last.q.dot(cam.quaternion)) > 1e-12) this.release();
    }
    // 押したままなら、置き直しのあと（移動が終わったら）も決まりを効かせる。決まりの無いまま回せると、真上を越える・空だけになる
    if (this.pressed && !busy) this.engaged = true;
    // ほかの道具がカメラ操作を止めている間（物を掴んで動かす・その場の見回し・方位の輪）は、決まりも休む
    this.armed = this.engaged && !busy && this.controls.enabled !== false;
    const polar = orbitPolar(cam.position, this.controls.target);
    // 真上の手前で止めるのは、いつも（置いた構図が真上からなら、その角度までは許す = 構図は動かさない）
    this.controls.minPolarAngle = Math.min(polar, ORBIT_RULES.minPolar);
    if (!this.armed) {
      // 操作していない間は、見上げは制限しない（見上げの構図を、そのまま保つ）
      this.controls.maxPolarAngle = Math.PI;
      return;
    }
    this.p0.copy(cam.position);
    this.t0.copy(this.controls.target);
    this.q0.copy(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const minY = this.env.groundY(cam.position.x, cam.position.z) + ORBIT_RULES.groundClearance;
    // 低いカメラは、急な見下ろしをしない（地面を近くから見下ろさない）。今の向きより戻されることはない
    if (this.env.groundLook?.() ?? true) this.controls.minPolarAngle = Math.min(polar, Math.max(this.controls.minPolarAngle, Math.PI / 2 - maxDownAt(cam.position.y - this.surfaceY(cam.position))));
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
      if (this.lost) {
        // 迷子のまま動かし始めた: このコマは取り消して、全体の見える所へ戻してもらう
        this.restore();
        this.lost = false;
        this.rescue = true;
        return;
      }
      this.applyRotation(sc);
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
    // 寄る（指 2 本を広げる）ときは、面の手前に残す距離（外からは 1.5m）より近づかない
    const ahead = d.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)) > 0.7 * d.length() ? (this.env.clear?.() ?? 0) : 0;
    const reach = ahead > 0 ? cam.position.clone().addScaledVector(d.clone().normalize(), ahead) : cam.position;
    if (this.env.blocked?.(this.p0, reach) || (sc && entersHouse(sc, this.p0, cam.position))) {
      this.restore();
      return;
    }
    // 外から寄るときは、1 枚の面が画面のほとんど（oneFace）になる手前まで（壁の塗りだけの絵にしない）
    if (ahead > 0 && this.env.faceFill) {
      const f0 = this.env.faceFill(this.p0, cam.quaternion);
      const at = new THREE.Vector3();
      const k = allowedFraction((s) => {
        const f = this.env.faceFill!(at.copy(this.p0).addScaledVector(d, s), cam.quaternion);
        return f < ORBIT_RULES.oneFace || f <= f0 + 1e-6;
      });
      if (k < 1) {
        const dt = tgt.clone().sub(this.t0);
        cam.position.copy(this.p0).addScaledVector(d, k);
        tgt.copy(this.t0).addScaledVector(dt, k);
        d.multiplyScalar(k);
        if (d.lengthSq() < 1e-12) return;
      }
    }
    if (!sc) return;
    // 寄る・引く（視線に沿った動き。指 2 本でつまむ）か、ずらす（画面に平行な動き）か
    const along = Math.abs(d.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion))) > 0.7 * d.length();
    const kind = along ? 'zoom' : 'move';
    const s = allowedMove(this.p0, d, cam.quaternion, cam.fov, cam.aspect, sc, kind, (pos, slack) => this.level(sc, pos, cam.quaternion, slack, kind));
    if (s < 1) {
      const dt = tgt.clone().sub(this.t0);
      cam.position.copy(this.p0).addScaledVector(d, s);
      tgt.copy(this.t0).addScaledVector(dt, s);
    }
    // 周辺まで見る画面で、建物が画面のまん中から外れる手前で止めた寄り引きは、残りを建物のまん中へ向けて続ける
    // （止まったきりにしない。寄れば建物へ寄っていき、引けば建物を画面の同じ所に置いたまま引く）
    if (s < 1 && sc.wide && along) this.zoomHome(sc, d.length() * (1 - s), d.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)) > 0);
    // 引いた（指 2 本でつまんだ）とき、家が画面のまん中から外れていたら、家のほうへ向け直す
    const back = cam.position.clone().sub(this.p0);
    if (along && back.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)) < 0) this.steerHome(back.length());
  }

  /**
   * 建物のまん中へ向かって len (m) 寄る（inward）／建物のまん中から離れる向きへ len 引く。向きは変えない。
   * カメラと建物のまん中を結ぶ線の上を動くので、建物のまん中は画面の同じ所に留まる。動けたら true
   */
  zoomHome(sc: OrbitScope, len: number, inward: boolean): boolean {
    const cam = this.camera;
    const to = homePivot(sc).sub(cam.position);
    const far = to.length();
    if (len < 1e-6 || far < 1) return false;
    const mv = to.multiplyScalar(((inward ? 1 : -1) * Math.min(len, inward ? far - 1 : len)) / far);
    // 引くときにカメラを下げない
    if (!inward && mv.y < 0) mv.y = 0;
    const from = cam.position.clone();
    const reach = inward ? from.clone().add(mv).addScaledVector(mv.clone().normalize(), this.env.clear?.() ?? 0) : from.clone().add(mv);
    if (this.env.blocked?.(from, reach) || entersHouse(sc, from, from.clone().add(mv))) return false;
    const s = allowedMove(from, mv, cam.quaternion, cam.fov, cam.aspect, sc, 'zoom');
    if (s <= 0) return false;
    cam.position.addScaledVector(mv, s);
    this.controls.target.addScaledVector(mv, s);
    return true;
  }

  /**
   * 引くとき（step = このコマで後ろへ下がった距離 m）、家が画面のまん中から外れていたら、視線を家のまん中へ少し向け直す。
   * 引く = 全体を見たい。家が端にある・写っていないまま引ききると、まわりの街並みだけの絵になる。
   * 家の全体を眺めているとき（keepLevel 3）・家の箱の中にいるとき（中庭・バルコニー）は何もしない。向け直したら true
   */
  steerHome(step: number): boolean {
    const sc = this.env.scope();
    const cam = this.camera;
    if (!sc || step <= 0 || sc.house.containsPoint(cam.position)) return false;
    if (keepLevel(sc, 'move', cam.position, cam.quaternion, cam.fov, cam.aspect) >= 3) return false;
    const home = homePivot(sc);
    const far = cam.position.distanceTo(home);
    if (far < 1) return false;
    const want = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(cam.position, home, cam.up));
    // 家までの距離の 1 割を引くごとに、残りの角度の 15% ずつ（10 回ほど引くと、家がまん中に来る）。
    // 周辺まで見る画面では、1 コマに残りの 4 分の 1 以上（建物がまん中から外れた構図から引いたときに、1〜2 回引けば建物がまん中へ来る）
    cam.quaternion.slerp(want, Math.min(1, Math.max(sc.wide ? ORBIT_RULES.steerWide : 0, (ORBIT_RULES.steerRate * step) / far)));
    this.controls.target.copy(cam.position).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), far);
    cam.lookAt(this.controls.target);
    return true;
  }

  /**
   * 回した 1 コマを、決まりに合う形で置き直す。
   * まず動かしたとおり（左右と上下の両方）。それが家を見失うときは、左右だけ・上下だけを順に試す
   * （限界に沿って滑る。斜めに動かしたときに、片方が限界でも固まらない）。どれもだめなら、そのコマを取り消す
   */
  private applyRotation(sc: OrbitScope | null) {
    const cam = this.camera;
    const tgt = this.controls.target;
    const full = { p: cam.position.clone(), t: tgt.clone(), q: cam.quaternion.clone() };
    const need = sc ? this.level(sc, this.p0, this.q0, ORBIT_RULES.keepSlack) : 0;
    this.face0 = this.env.faceFill ? this.env.faceFill(this.p0, this.q0) : 0;
    if (this.place(sc, need, full)) {
      // 家のすぐそばで、家を見失ったまま回し続けている（空・遠くだけ）: しばらく続いたら、全体の見える所へ戻す
      const blind = !!sc && need === 0 && this.near(sc, cam.position) && this.level(sc, cam.position, cam.quaternion) === 0;
      this.stuck = blind ? this.stuck + 1 : 0;
      if (blind && this.pressed && this.stuck >= ORBIT_RULES.stuckFrames) {
        this.stuck = 0;
        this.rescue = true;
      }
      return;
    }
    const s0 = new THREE.Spherical().setFromVector3(this.p0.clone().sub(this.t0));
    const s1 = new THREE.Spherical().setFromVector3(full.p.clone().sub(full.t));
    if (Math.abs(s1.theta - s0.theta) > 1e-7 && Math.abs(s1.phi - s0.phi) > 1e-7) {
      for (const [theta, phi] of [
        [s1.theta, s0.phi],
        [s0.theta, s1.phi],
      ]) {
        const p = new THREE.Vector3().setFromSphericalCoords(s1.radius, phi, theta).add(full.t);
        const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(p, full.t, cam.up));
        if (this.place(sc, need, { p, t: full.t.clone(), q })) {
          this.stuck = 0;
          return;
        }
      }
    }
    this.restore();
    this.rotating = false;
    // 家が画面のまん中あたりに写っているあいだ（段 2 以上）は、限界で止まるだけ。全体の眺めへは飛ばない
    // （壁ぎわ・限界の向きで押し続けると、前触れなく全体へ飛んでいた）。全体へ戻すのは、壁の端と空だけのような写りの悪い絵のまま動けないとき
    if (sc && need >= ORBIT_RULES.framedLevel) {
      this.stuck = 0;
      return;
    }
    if (this.pressed && ++this.stuck >= ORBIT_RULES.stuckFrames) {
      this.stuck = 0;
      this.rescue = true;
    }
  }

  /** 回した後の姿勢（軸のまわりの回転に直す前）を置いてみる。決まりに合えば true（カメラはその姿勢）。合わなければ false（カメラは中途半端なまま） */
  private place(sc: OrbitScope | null, need: number, pose: { p: THREE.Vector3; t: THREE.Vector3; q: THREE.Quaternion }): boolean {
    const cam = this.camera;
    const tgt = this.controls.target;
    cam.position.copy(pose.p);
    cam.quaternion.copy(pose.q);
    tgt.copy(pose.t);
    let turning = false;
    if (this.pivot) {
      const d = pivotShift(this.pivot, tgt, this.q0, cam.quaternion);
      cam.position.add(d);
      tgt.add(d);
      turning = true;
      // 壁ぎわ（家の箱の nearHold 以内）では、回しても家の箱に今より近づかない: 距離を保って家のまわりを滑る
      if (sc && !sc.wide && !sc.house.containsPoint(this.p0)) {
        // 横へだけ押し戻す（家のまん中から斜め下へ押すと、回すたびに目の高さが下がっていく）
        const off = holdOff(sc, this.p0, cam.position, homePivot(sc).setY(cam.position.y), ORBIT_RULES.nearHold);
        if (off) {
          cam.position.add(off);
          tgt.add(off);
        }
      }
    }
    if (this.env.blocked?.(this.p0, cam.position) || (sc && (entersHouse(sc, this.p0, cam.position) || tooClose(sc, this.p0, cam.position) || tooLow(sc, this.p0, cam.position)))) {
      // 軸のまわりに回ると壁に当たる・家の中へ入る・家に近づきすぎる: その場で向きだけ変える（壁のすぐ前で回したときに、動かなくならないように）。
      // 周辺まで見る画面では、向きが変わって建物がまん中から外れ始めたら、下の turnAboutHome が、距離を保って建物のまわりを滑らせる
      tgt.sub(cam.position).add(this.p0);
      cam.position.copy(this.p0);
      turning = false;
    }
    if (sc && need > 0 && this.level(sc, cam.position, cam.quaternion) < need) {
      // 家を見失う回し方: 軸を家のまん中へ引き戻して、同じだけ回す（家は画面の同じ所に留まり、遠ざかりもしない）。
      // それもできない（地面に潜る・壁に当たる）ときは、家がまん中あたりに残るところまで横へ引き戻す
      if (!this.turnAboutHome(sc, need) && !this.slideBack(sc, need)) return false;
    }
    // 地面より下へは行かない（見上げる向きは上下の限界で止めてあるが、軸が横・後ろにあると、見下ろす向きでも下がる）
    if (cam.position.y < this.p0.y && cam.position.y < this.env.groundY(cam.position.x, cam.position.z) + ORBIT_RULES.groundClearance - 0.02) return false;
    if ((this.env.groundLook?.() ?? true) && this.looksAtGround(cam.position, cam.quaternion, this.p0, this.q0)) return false;
    // 壁ぎわ・くぼみで回して、1 枚の壁が画面のほとんど（oneFace）になる向きへは回らない（今すでにそうなら、それより悪くならない向きだけ）
    if (this.env.faceFill) {
      const f = this.env.faceFill(cam.position, cam.quaternion);
      if (f >= ORBIT_RULES.oneFace && f > this.face0 + 1e-6) return false;
    }
    if (this.pressed) this.rotating = turning && !!this.pivot;
    return true;
  }

  /** このコマの回転を、家のまん中を軸にした回転に置き換える。できたら、残りの操作も家のまん中が軸 */
  private turnAboutHome(sc: OrbitScope, need: number): boolean {
    const cam = this.camera;
    const home = homePivot(sc);
    const dq = cam.quaternion.clone().multiply(this.q0.clone().invert());
    const pos = this.p0.clone().sub(home).applyQuaternion(dq).add(home);
    const tgt = this.t0.clone().sub(home).applyQuaternion(dq).add(home);
    // 家のまん中を軸に回ると、角のあたりで家に近づきすぎる（周辺まで見る画面では 6m、ふつうの画面でも壁ぎわ 3m 以内では今の距離より）。
    // 距離を保って、家のまわりを滑る（家のまん中から離れる向きへ押し戻すので、家のまん中は画面の同じ所に留まる）
    // （ふつうの画面の壁ぎわでは横へだけ押し戻す。目の高さを保つ）
    const off = sc.wide ? holdOff(sc, this.p0, pos, home) : holdOff(sc, this.p0, pos, home.clone().setY(pos.y), ORBIT_RULES.nearHold);
    if (!off) return false;
    pos.add(off);
    tgt.add(off);
    if (this.level(sc, pos, cam.quaternion) < need) {
      // 家のまん中は画面の同じ所に留まるが、家の向きが変わって端がまん中あたりから外れた: その分だけ横へ寄せる
      const back = pullBack(sc, pos, cam.quaternion, cam.fov, cam.aspect, need);
      if (!back) return false;
      pos.add(back);
      tgt.add(back);
      if (this.level(sc, pos, cam.quaternion) < need) return false;
    }
    const minY = this.env.groundY(pos.x, pos.z) + ORBIT_RULES.groundClearance;
    if (pos.y < minY && pos.y < this.p0.y) return false;
    if (this.env.blocked?.(this.p0, pos) || entersHouse(sc, this.p0, pos) || sc.house.distanceToPoint(pos) < Math.min(sc.standOff, sc.house.distanceToPoint(this.p0)) - 1e-3 || tooLow(sc, this.p0, pos)) return false;
    this.controls.target.copy(tgt);
    cam.position.copy(pos);
    if (this.pivot) this.pivot = home;
    return true;
  }

  /** 家が画面のまん中あたりに残るところまで、画面に平行に引き戻す */
  private slideBack(sc: OrbitScope, need: number): boolean {
    const cam = this.camera;
    const back = pullBack(sc, cam.position, cam.quaternion, cam.fov, cam.aspect, need);
    if (!back) return false;
    const to = cam.position.clone().add(back);
    const minY = this.env.groundY(to.x, to.z) + ORBIT_RULES.groundClearance;
    if (to.y < minY && to.y < cam.position.y) return false;
    if (this.env.blocked?.(cam.position, to) || entersHouse(sc, cam.position, to) || tooClose(sc, cam.position, to) || tooLow(sc, cam.position, to) || this.level(sc, to, cam.quaternion) < need) return false;
    cam.position.copy(to);
    this.controls.target.add(back);
    return true;
  }

  /** ホイール・ボタンの寄り引き（Viewer が自前で動かす分）に、同じ決まりを当てる。返り値 = 動かしてよい割合 */
  limitMove(d: THREE.Vector3): number {
    const sc = this.env.scope();
    if (!sc) return 1;
    const cam = this.camera;
    return allowedMove(cam.position, d, cam.quaternion, cam.fov, cam.aspect, sc, 'zoom', (pos, slack) => this.level(sc, pos, cam.quaternion, slack, 'zoom'));
  }

  /**
   * 家がどのくらい画面に残っているか（keepLevel ＋ 形そのものへの視線）。
   * 家のすぐそば・中にいるときは、箱はいつも「画面に掛かっている」になるので、形そのものがどのくらい写っているかで決める:
   * まん中あたりの視線の半分以上が形に当たっていなければ 1 どまり、画面の全体でも 4 分の 1 以下（壁の端・屋根の端と空だけ）なら 0.5、
   * どこにも写っていなければ 0（段を細かく分けるほど、少しずつ見失っていく回し方を止められる）。
   * 形 = 家と敷地の地面。真上に近い向き（steepLook より急な見下ろし）では家だけ（芝・舗装だけの絵を「家が写っている」に数えない）。
   * 離れているときは箱の判定を信じる（小さく写る家は、まばらな視線の間に落ちることがある）
   */
  private level(sc: OrbitScope, pos: THREE.Vector3, quat: THREE.Quaternion, slack = 0, kind: 'move' | 'zoom' = 'move'): number {
    const lv = keepLevel(sc, kind, pos, quat, this.camera.fov, this.camera.aspect, slack);
    // 周辺まで見る画面は、箱の判定だけ（建物の 6m 手前より近くへは行かないので、壁の端・屋根の端だけの絵にはならない）
    if (lv === 0 || !this.env.sees || sc.wide) return lv;
    const near = this.near(sc, pos);
    // 真上に近い向きでは、敷地の地面は数えない（家の形だけ）
    const steep = new THREE.Vector3(0, 0, -1).applyQuaternion(quat).y < -Math.sin(ORBIT_RULES.steepLook);
    if (kind === 'zoom') {
      // 寄る・引く: 庭木が画面のまん中あたりの半分以上を隠しているときは、隠すほど低い段（2〜2.5）。
      // 木へ寄りきって、木だけの絵にしない（輪切り模型で庭木へ寄るときも）。家から離れていても数える（木は家より手前にある）
      const hid = this.env.hidden?.(pos, quat, ORBIT_RULES.sightSpread) ?? 0;
      const cap = hid >= ORBIT_RULES.sightShare ? 3 - hid : 3;
      return Math.min(cap, this.zoomLevel(sc, lv, pos, quat, near, steep));
    }
      // （箱の角が画面のまん中あたりに掛かっていても、写っているのは舗装と壁の付け根だけ、ということがある）。
      // 家が写っているあいだは 2 より下げない（引くのは、家が画面に残っていれば止めない。allowedMove）
    if (lv > 1) {
      const share = this.env.sees(pos, quat, ORBIT_RULES.sightSpread, steep);
      if (near ? share >= ORBIT_RULES.sightShare : share > 0) return lv;
    }
    if (!near) return 1;
    // 画面のどこかに: まるで写っていなければ 0、片側の 1 列ぶんほど（壁の端・屋根の端だけ）なら 0.5
    const wide = this.env.sees(pos, quat, ORBIT_RULES.viewShrink, steep);
    // 真上に近い向きで、家は写っていないが敷地の地面は写っている: 迷子（0）ではない。ただし、家が少しでも写っている絵（0.5）より下
    if (wide === 0) return steep && this.env.sees(pos, quat, ORBIT_RULES.viewShrink, false) > 0 ? 0.25 : 0;
    return wide <= ORBIT_RULES.sightShare / 2 ? 0.5 : 1;
  }

  /**
   * 寄る・引く: 家のすぐそばの外では、箱ではなく形そのものがどのくらい写っているかで段を下げる
   * （箱の角が画面のまん中あたりに掛かっていても、写っているのは舗装と壁の付け根だけ、ということがある）。
   * 家が写っているあいだは 2 より下げない（引くのは、家が画面に残っていれば止めない。allowedMove）
   */
  private zoomLevel(sc: OrbitScope, lv: number, pos: THREE.Vector3, quat: THREE.Quaternion, near: boolean, steep: boolean): number {
    if (lv < 3 || !near || sc.house.containsPoint(pos) || !this.env.sees) return lv;
    if (this.env.sees(pos, quat, ORBIT_RULES.sightSpread, steep) >= ORBIT_RULES.sightShare) return 3;
    const all = this.env.sees(pos, quat, ORBIT_RULES.viewShrink, steep);
    return all === 0 ? 2 : all <= ORBIT_RULES.sightShare / 2 ? 2.25 : 2.5;
  }

  /**
   * 回した後の姿勢が、地面を近くから見下ろしているか（groundLook）。
   * 軸のまわりの回転は、カメラの高さも変える（低い軸のまわりを回ると、見下ろしながら地面へ降りる）ので、置いた後の姿勢で確かめる。
   * 動かす前からそうで、良くなる向き（高くなる・見下ろしが浅くなる）なら止めない
   */
  private looksAtGround(pos: THREE.Vector3, quat: THREE.Quaternion, pos0: THREE.Vector3, quat0: THREE.Quaternion): boolean {
    const f = (p: THREE.Vector3, q: THREE.Quaternion) => {
      const down = -Math.asin(Math.max(-1, Math.min(1, new THREE.Vector3(0, 0, -1).applyQuaternion(q).y)));
      const h = p.y - this.surfaceY(p);
      return { down, h, bad: down > maxDownAt(h) + 0.01 };
    };
    const a = f(pos, quat);
    if (!a.bad) return false;
    const b = f(pos0, quat0);
    return !(b.bad && a.down <= b.down + 1e-6 && a.h >= b.h - 1e-6);
  }

  /** その位置の真下の面（屋根・床・地面）の高さ */
  private surfaceY(p: THREE.Vector3): number {
    return this.env.below?.(p) ?? this.env.groundY(p.x, p.z);
  }

  /** 家のすぐそば・中にいるか（家の大きさの半分より近い） */
  private near(sc: OrbitScope, pos: THREE.Vector3): boolean {
    return sc.house.distanceToPoint(pos) <= sc.house.getSize(new THREE.Vector3()).length() / 2;
  }

  /** 家のすぐそば・中にいるのに、形そのもの（家・敷地の地面）が画面のどこにも写っていないか */
  private shapeGone(sc: OrbitScope, pos: THREE.Vector3, quat: THREE.Quaternion, spread: number): boolean {
    return !!this.env.sees && this.near(sc, pos) && this.env.sees(pos, quat, spread) === 0;
  }

  private restore() {
    this.camera.position.copy(this.p0);
    this.camera.quaternion.copy(this.q0);
    this.controls.target.copy(this.t0);
  }
}
