/**
 * 内観のカットの「画面に何が写るか」を数える。
 *
 * カメラの立ち位置と向きを決めるとき、見通しの長さだけで選ぶと、画面の半分が何も無い壁・窓の外だけ・
 * ベッドの真上、という絵が出る（お客様の図面の点検で、ほぼ全部の家に出ていた）。
 * そこで、画面を格子に割って 1 マスずつ光線を飛ばし、当たった物を
 *   窓の外／何も無い壁／床／天井／家具・設備（種類ごと）／階段／吹抜
 * に分けて、画面に占める割合を出す。カットの採点（rateFrame）と、説明文の言葉選びに使う。
 *
 * 光線は「距離だけ」を返す関数（RayFn）でよい。当たった物の種類は、図面のデータ（窓の位置・家具の箱・階段の範囲・
 * 床と天井の高さ）から幾何で決めるので、3D の部品に手を入れずに済み、合成のデータでテストできる。
 */
import * as THREE from 'three';

/**
 * 原点から方向へのレイの到達距離（障害物がなければ far）。
 * hit があれば、当たった物の材質も分かる（key = 「b:材質キー」= 建物、「f:材質キー」= 家具。3D から作った光線はこれを持つ）。
 * 無ければ、当たった点の位置と図面のデータ（家具の箱・階段の範囲・床と天井の高さ）から種類を決める
 */
export type RayFn = ((origin: THREE.Vector3, dir: THREE.Vector3, far: number) => number) & {
  hit?: (origin: THREE.Vector3, dir: THREE.Vector3, far: number) => { dist: number; key: string };
};

/** 家具・設備の箱（ワールド座標 m）と種類 */
export interface FrameBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  y0: number;
  y1: number;
  cls: FurnClass;
  /** 後から届くラウンジチェア */
  chair?: boolean;
  /** レンジフード（頭の上の物。目の高さをふさぐ物には数えない） */
  hood?: boolean;
  /** 便器・浴槽など、トイレ・浴室の中の器具。どの部屋のカットにも写さない（戸が無い・開いているトイレが、居間のカットの奥に写ることがある） */
  sanitary?: boolean;
}

/** fit = キッチン・収納・洗面などの設備と造作、seat = ソファ・椅子の張地、wood = 食卓・机・棚などの木の家具 */
export type FurnClass = 'fit' | 'seat' | 'bed' | 'wood' | 'tv' | 'green' | 'other';

/** 外に面した窓 1 つ（壁の上の線分と高さの範囲） */
export interface WinQuad {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  y0: number;
  y1: number;
}

export interface FrameRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 1 つの階の、カメラから見える物の手掛かり */
export interface FrameScene {
  ray: RayFn;
  /** カメラの立つ床と、その天井の高さ（ワールド m） */
  floorY: number;
  ceilY: number;
  boxes: FrameBox[];
  wins: WinQuad[];
  /** この階の階段の範囲 */
  stairs: FrameRect[];
  /** 床に開いた所（この階の吹抜の区画・下り階段の口）。そこを通る視線は下の階へ抜ける */
  floorHoles: THREE.Vector2[][];
  /** 天井の無い所（上の階の吹抜の区画・上り階段の口）。そこを通る視線は上の階へ抜ける */
  ceilHoles: THREE.Vector2[][];
  /** 玄関戸（黒い戸は玄関の見せ場。壁とは分けて数える） */
  entry?: { x: number; z: number; r: number };
  /**
   * 閉じた戸の板（この階）。光線が板を通り抜けるのは、ガラスの戸だけ（板の戸は光線が止まる）。
   * すぐ手前の閉じたガラス戸ごしに撮ると、戸の框が画面を割り、ガラスの映り込みで向こうがかすむ
   */
  leaves?: WinQuad[];
  /**
   * この部屋の形（入れたときだけ）。玄関・ホールのカットで、この外（0.4m より先）にある家具は「隣の部屋の家具」として、
   * 主役にも手前の家具にも数えない（ガラス越しに居間のソファが見えるだけの玄関のカットを、玄関の見せ場と取り違えない）
   */
  own?: THREE.Vector2[];
  /** カメラを置く部屋の形（外構の木の枝葉が、部屋の外に見えているのか・部屋の中まで出ているのかを見分ける） */
  room?: THREE.Vector2[];
  /**
   * ベッドの範囲（寝具の箱を、枠・ヘッドボードの分だけ広げたもの）。3D から作った光線がこの中の家具に当たったら、材質が木・白でもベッドに数える
   * （ベッドの木枠が「食卓・机・棚」、白い枕が「キッチン・造作」に数えられていた）
   */
  beds?: FrameBox[];
  /** この階のトイレ・浴室の区画。3D から作った光線が、この中の器具（家具の材質）に当たったら「便器・浴槽が写る」 */
  sanitaryRooms?: THREE.Vector2[][];
  /** その階の、空に開いた区画（中庭・1 階の吹抜の印）。部屋の形の中に入れ子になっていても、ここの木は外の木 */
  outdoor?: THREE.Vector2[][];
}

/** 画面に占める割合（どれも 0〜1。全部のマスに対する割合） */
export interface FrameStats {
  /** 窓の外（庭・空） */
  win: number;
  /** 何も無い壁（壁と同じ色の戸を含む） */
  wall: number;
  /** そのうち、真横からなめるように見ている窓（外の景色は見えず、ガラスと枠の斜めの帯になる） */
  graze: number;
  /** カメラから 1.3m 以内の壁（壁に張り付いた絵）。目の高さをふさぐ階段の側板・戸の板・すぐ横の窓も数える */
  nearWall: number;
  /** 画面の左 1/3・右 1/3 のうち、近い壁（2m 以内）が占める割合の大きいほう（0〜1。その 1/3 の中での割合） */
  sideWall: number;
  floor: number;
  ceil: number;
  /** 家具・設備の全部 */
  furn: number;
  fit: number;
  seat: number;
  bed: number;
  wood: number;
  tv: number;
  green: number;
  stairs: number;
  /** 階段のうち、カメラから 2.4m 以内の分（昇り口のすぐ前・階段のすぐ横から見た、段板・側板の大写し） */
  stairsNear: number;
  /** 吹抜（上へ・下へ抜ける視線） */
  open: number;
  /** 玄関戸 */
  door: number;
  /** 隣の部屋の家具（FrameScene.own を入れたときだけ。主役には数えない） */
  beyond: number;
  /** すぐ手前（2m 以内）の閉じたガラス戸ごしに見ている割合 */
  glass: number;
  /** アクセントの壁（石目・タイルの面。何も無い壁には数えない） */
  accent: number;
  /** 手前の低い家具（2.6m 以内・床から 0.95m まで）が画面の下 1/3 に占める割合（天板・ソファの背・食卓） */
  fore: number;
  /** 家具までの距離の平均（m。家具が写らなければ 0）。寝室は、ベッドを少し離れて見るほど全体が入る */
  furnDist: number;
  /** 家具の割合を、距離で重み付けしたもの（1m 以内は 2 割、2.5m より先は全部）。すぐ手前で大きく写る家具より、少し離れて全体が見える家具を主役に数える */
  furnW: number;
  /** 画面の下の縁の行で、手前（2.2m 以内）の家具に当たる割合。大きいほど、家具が下の縁で切れている（家具の上から撮ったように見える） */
  cut: number;
  /** カメラのすぐ前（1.5m 以内）の家具の全部 */
  foreAll: number;
  /** 目の高さ（床から 0.9〜1.7m）をふさぐ、1.6m 以内の家具 */
  block: number;
  /**
   * 便器・浴槽（トイレ・浴室の中の器具）が写っている割合。少しでも写れば出せない。
   * 格子の光線の間に落ちる小さな写り込みも拾うように、器具の箱を狙った光線でも確かめる（見えていれば、最低でも 1 マス分）
   */
  sanitary: number;
  /** 画面の真ん中の 1/3（左右方向）のうち、主役（家具・窓の外・階段・吹抜・玄関戸・アクセントの壁）が占める割合（0〜1。その 1/3 の中での割合） */
  mid: number;
  /**
   * 下の縁から上へ続く、手前（2.6m 以内）の家具のかたまりが画面に占める割合。
   * cut（下の縁の行だけ）と違い、切れた家具が画面のどれだけを埋めているかが分かる（掛け布団が画面の下半分を占める寝室、食卓のすぐ後ろからの絵）
   */
  crop: number;
  /**
   * 手前（3.4m 以内）の食卓・調理台の天板の面が画面に占める割合。上から見下ろした天板の広がりだけを数える（crop は下の縁から続く分だけなので、
   * 少し離れた食卓が画面の下 1/3 を横切る絵を小さく数えていた）
   */
  slab?: number;
  /** 手前（3.6m 以内）の冷蔵庫が画面に占める割合（背の高い白い箱の大写し） */
  fridge?: number;
  /** 画面の上の縁で、照明の笠・レンジフードが切れている幅の割合（topCutShare。LDK の出せる候補だけに付く） */
  topCrop?: number;
  /** 画面の真ん中の帯（目の高さ）の見通しの平均（m。8m で頭打ち） */
  depth: number;
  /** 画面の左端・右端の列の、壁までの距離の平均（m。正対の左右対称を測る） */
  left: number;
  right: number;
}

const FAR = 40;

/**
 * カットの一覧を作るのに掛けた手間（速さの見張り用。テストと点検が読む。数え始める前に resetShotCost で 0 に戻す）。
 * 時間は機械の混み具合でぶれるので、光線の本数と、数えた構図の数で見る
 */
export const shotCost = {
  /** 画面の内訳を数えるために飛ばした光線の本数 */
  rays: 0,
  /** そのうち、格子ではなく物を狙って飛ばした本数（細い高窓・便器と浴槽の箱） */
  aimed: 0,
  /** 内訳を数えた構図の数（途中で見切ったものを含む） */
  frames: 0,
  /** そのうち、途中で「出せない」と決まって見切った数 */
  gaveUp: 0,
  /** 候補を採点した部屋の数（同じ部屋の使い回しは数えない） */
  rooms: 0,
  /** 立ち位置 × 向きの候補の数 */
  cands: 0,
  /** そのうち、光線を飛ばす前に落とした数 */
  screened: 0,
  /** 外観のカットの向きを決めるのにかかった時間 (ms) */
  extMs: 0,
};
export function resetShotCost(): void {
  for (const k of Object.keys(shotCost) as (keyof typeof shotCost)[]) shotCost[k] = 0;
}

function inPoly(x: number, z: number, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > z !== b.y > z && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 3D から作った光線が当たった物の材質キー（「b:材質」= 建物、「f:」= 家具、「o:」= 外構の木）の見分け */
const KEY_FURN = /^[fo]:/;
const KEY_FLOOR = /^[fo]:|^b:int\.(floor|wetFloor|entranceFloor|tatami|slab)|^b:ext\.(balcony|terrace|concrete)|^b:l\./;
const KEY_CEIL = /^b:int\.ceiling|^b:ext\.soffit|^b:f\.(downlight|cove(Glow)?$)/;
const KEY_STAIRS = /^b:int\.stairs|^b:f\.metal/;

/**
 * その材質キーの物が、frameStats で「何も無い壁」に数えられるか（壁・壁と同じ色の戸の板など。家具・床・天井・階段・造作の木・玄関戸・アクセントの壁は違う）。
 * 目の高さの水平な光線が当たった物について使う
 */
export function isBlankWallKey(key: string): boolean {
  return !KEY_FURN.test(key) && !KEY_FLOOR.test(key) && !KEY_CEIL.test(key) && !KEY_STAIRS.test(key) && key !== 'b:f.wood' && key !== 'b:ext.door' && key !== 'b:int.accent';
}

/** 家具の材質キーから種類を決める（furniture.ts が置いた物の箱には、材質キーしか付いていない） */
export function furnClass(key: string | undefined): FurnClass {
  const k = key ?? '';
  if (/bedding/.test(k)) return 'bed';
  if (/fabric|throw/.test(k)) return 'seat';
  if (/screen/.test(k)) return 'tv';
  if (/leaf|pot|soil/.test(k)) return 'green';
  if (/counter|cabinet|stainless|hood|fridge|stoneTop|carcass|kick|handle|chrome|joint|mirror|white|water/.test(k)) return 'fit';
  if (/wood|tableLeg|book|cord/.test(k)) return 'wood';
  return 'other';
}

/** 点から多角形の辺までの最短距離（m） */
function distToPoly(x: number, z: number, poly: THREE.Vector2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j].x;
    const az = poly[j].y;
    const dx = poly[i].x - ax;
    const dz = poly[i].y - az;
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** 光線と箱の交わる距離（交わらなければ Infinity）。原点が箱の中なら 0 */
function rayBox(o: THREE.Vector3, d: THREE.Vector3, b: FrameBox): number {
  // 1 本の光線ごとに何十回も呼ばれるので、配列を作らずに x・y・z の順で絞る
  let t0 = 0;
  let t1 = Infinity;
  if (Math.abs(d.x) < 1e-9) {
    if (o.x < b.minX || o.x > b.maxX) return Infinity;
  } else {
    let a = (b.minX - o.x) / d.x;
    let c = (b.maxX - o.x) / d.x;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(d.y) < 1e-9) {
    if (o.y < b.y0 || o.y > b.y1) return Infinity;
  } else {
    let a = (b.y0 - o.y) / d.y;
    let c = (b.y1 - o.y) / d.y;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    if (t0 > t1) return Infinity;
  }
  if (Math.abs(d.z) < 1e-9) {
    if (o.z < b.minZ || o.z > b.maxZ) return Infinity;
  } else {
    let a = (b.minZ - o.z) / d.z;
    let c = (b.maxZ - o.z) / d.z;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    if (t0 > t1) return Infinity;
  }
  return t0;
}

/** 光線が窓を通る距離（通らなければ Infinity） */
function rayWin(o: THREE.Vector3, d: THREE.Vector3, w: WinQuad): number {
  const ex = w.bx - w.ax;
  const ez = w.bz - w.az;
  const den = d.x * ez - d.z * ex;
  if (Math.abs(den) < 1e-9) return Infinity;
  const t = ((w.ax - o.x) * ez - (w.az - o.z) * ex) / den;
  if (t <= 0.02) return Infinity;
  const u = ((w.ax - o.x) * d.z - (w.az - o.z) * d.x) / den;
  if (u < 0 || u > 1) return Infinity;
  const y = o.y + d.y * t;
  return y >= w.y0 && y <= w.y1 ? t : Infinity;
}

/**
 * 窓を見る角度（壁の面と視線のなす角の sin。水平面で測る）。0 に近いほど、窓を真横からなめるように見ている。
 * 窓のある壁に沿って立つと、窓は細い帯にしか写らず、ガラスと枠の斜めの大写しになる（窓の外の景色は見えない）
 */
function winGrazing(d: THREE.Vector3, w: WinQuad): number {
  const ex = w.bx - w.ax;
  const ez = w.bz - w.az;
  const el = Math.hypot(ex, ez) || 1;
  const dl = Math.hypot(d.x, d.z) || 1;
  return Math.abs(d.x * ez - d.z * ex) / (el * dl);
}

/**
 * 光線の関数に、箱の障害物を足す（当たった物の材質は key）。
 * 観葉植物・室内の木の葉は、影の計算から外してある薄い板の集まりで光線に当たらない。葉の茂る範囲を箱にして足すと、
 * 「葉の中にカメラを置く」「目の前の葉で画面が埋まる」向きを、ほかの家具と同じ決まり（目の高さをふさぐ物・手前の家具）で落とせる
 */
export function withBoxes(ray: RayFn, boxes: FrameBox[], key: string): RayFn {
  if (!boxes.length) return ray;
  // 同じ立ち位置から何百本も飛ばすので、立ち位置ごとに一度だけ、箱を近い順に並べておく（平面での、箱までの最短の隔たり）。
  // 光線が箱に当たる距離は、この隔たりより短くならない。だから、元の光線が当たった距離より遠い箱は調べずに済む
  let ox = NaN;
  let oz = NaN;
  let near: FrameBox[] = [];
  let gap: number[] = [];
  const sortFor = (o: THREE.Vector3) => {
    ox = o.x;
    oz = o.z;
    const list = boxes.map((b) => ({ b, g: Math.max(b.minX - o.x, o.x - b.maxX, b.minZ - o.z, o.z - b.maxZ) })).sort((p, q) => p.g - q.g);
    near = list.map((e) => e.b);
    gap = list.map((e) => e.g);
  };
  /** limit より手前で当たる箱のうち、いちばん近い距離（無ければ limit） */
  const nearest = (o: THREE.Vector3, d: THREE.Vector3, limit: number) => {
    if (o.x !== ox || o.z !== oz) sortFor(o);
    let t = limit;
    for (let i = 0; i < near.length; i++) {
      if (gap[i] - 1e-6 >= t) break;
      const k = rayBox(o, d, near[i]);
      if (k < t) t = k;
    }
    return t;
  };
  const fn: RayFn = (o, d, far) => nearest(o, d, ray(o, d, far));
  if (ray.hit) {
    const base = ray.hit;
    fn.hit = (o, d, far) => {
      const h = base(o, d, far);
      const t = nearest(o, d, h.dist);
      return t < h.dist ? { dist: t, key } : h;
    };
  }
  return fn;
}

/**
 * その立ち位置・向きで、画面に何がどれだけ写るか。
 * カメラは水平（縦線が垂直の建築写真）で、tilt = 見る先の上下の傾き（tan。下向きが負）だけレンズをずらす。
 * @param dir 水平の向き（単位ベクトル）
 */
export function frameStats(sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number, nx = 13, ny = 8): FrameStats {
  return scanFrame(sc, pos, dir, tilt, vfov, aspect, nx, ny, null)!;
}

/**
 * frameStats と同じ内訳を返す。ただし、数えている途中で「この構図は出せない」と決まったら（rateFrame が必ず落とす本数に達したら）、
 * 残りの光線を飛ばさずに null を返す。最後まで数えたときの値は frameStats と 1 ビットも違わない。
 * @param nearAt 画面の横の位置（-1〜1）ごとの、目の高さの見通し（m）。渡すと、見通しの短い列（壁・物が近い列）から先に飛ばして、早く見切る
 */
export function frameStatsUnless(goal: FrameGoal, sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number, nx = 13, ny = 8, nearAt?: (sx: number) => number): FrameStats | null {
  return scanFrame(sc, pos, dir, tilt, vfov, aspect, nx, ny, sureFailLimits(goal), nearAt);
}

interface FailLimits {
  /** 便器・浴槽は 1 本でも当たれば出せない */
  sanitary: number;
  nearWall: number;
  block: number;
  win: number;
  foreAll: number;
  glass: number;
  wall: number;
}

/**
 * rateFrame が「本数だけ」で必ず落とす条件（数えるほど増える一方の割合）。goal ごとの上限（これを超えたら出せない）。
 * rateFrame の同じ条件と数字を揃えること（tests/interiorShotFrame.test.ts が、見切った構図は必ず rateFrame でも落ちることを確かめる）
 */
export function sureFailLimits(goal: FrameGoal): FailLimits {
  const entry = goal === 'entry';
  const atrium = goal === 'atrium';
  // 何も無い壁は、主役がどれだけ写っていても 0.55 + 0.13 を超えたら落ちる（寝室の低いベッドは、頭板の分 +0.05。rateFrame と同じ）
  return { sanitary: 0, nearWall: entry || atrium ? 0.12 : 0.2, block: 0.07, win: 0.58, foreAll: 0.36, glass: 0.3, wall: entry ? 0.45 : atrium ? 0.55 : 0.55 + 0.13 + (goal === 'bedroom' && !(globalThis as { __NO_WHITE_BEDROOM?: boolean }).__NO_WHITE_BEDROOM ? 0.05 : 0) };
}

/** 画面の内訳を数える作業用の入れ物（1 本ごとの小数の足し分。行の順を変えて飛ばしても、足す順は上の行からにするため） */
let scanCap = 0;
let scanFurnDist = new Float64Array(0);
let scanFurnW = new Float64Array(0);
let scanDepth = new Float64Array(0);

function scanFrame(sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number, nx: number, ny: number, lim: FailLimits | null, nearAt?: (sx: number) => number): FrameStats | null {
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const right = new THREE.Vector3(-dir.z, 0, dir.x);
  const st: FrameStats = { win: 0, wall: 0, graze: 0, nearWall: 0, sideWall: 0, floor: 0, ceil: 0, furn: 0, fit: 0, seat: 0, bed: 0, wood: 0, tv: 0, green: 0, stairs: 0, stairsNear: 0, open: 0, door: 0, beyond: 0, glass: 0, accent: 0, fore: 0, furnDist: 0, furnW: 0, cut: 0, foreAll: 0, block: 0, sanitary: 0, mid: 0, crop: 0, slab: 0, fridge: 0, depth: 0, left: 0, right: 0 };
  const d = new THREE.Vector3();
  let furnDistSum = 0;
  let cutN = 0;
  let depthSum = 0;
  let depthN = 0;
  let sideL = 0;
  let sideR = 0;
  let sideN = 0;
  let leftSum = 0;
  let rightSum = 0;
  let edgeN = 0;
  let midN = 0;
  let midS = 0;
  // 便器・浴槽の箱（この立ち位置から 12m 以内）
  const sans = sc.boxes.filter((b) => b.sanitary && Math.max(b.minX - pos.x, pos.x - b.maxX, b.minZ - pos.z, pos.z - b.maxZ) < 12);
  // カメラの位置で一度だけ: 視線が届きうる箱（8m 以内）に絞る（距離だけの光線のときに使う）
  const boxes = sc.ray.hit ? [] : sc.boxes.filter((b) => Math.max(b.minX - pos.x, pos.x - b.maxX, b.minZ - pos.z, pos.z - b.maxZ) < 9);
  // すぐ手前の戸だけ見る
  const leaves = (sc.leaves ?? []).filter((l) => Math.min(Math.hypot(l.ax - pos.x, l.az - pos.z), Math.hypot(l.bx - pos.x, l.bz - pos.z), Math.hypot((l.ax + l.bx) / 2 - pos.x, (l.az + l.bz) / 2 - pos.z)) < 2.6);
  const n = nx * ny;
  if (scanCap < n) {
    scanCap = n;
    scanFurnDist = new Float64Array(n);
    scanFurnW = new Float64Array(n);
    scanDepth = new Float64Array(n);
  }
  const furnDistOf = scanFurnDist.fill(0, 0, n);
  const furnWOf = scanFurnW.fill(0, 0, n);
  const depthOf = scanDepth.fill(0, 0, n);
  // 途中で見切るときは、出せない理由が早く出る順に飛ばす: 行は目の高さ → その下 → その上…、列は（見通しが分かっていれば）近い物のある列から。
  // 本数は順に関係なく同じ。小数の足し算（距離の平均など）は、最後に上の行から順に足すので、結果は飛ばす順に関係なく同じ
  const rows: number[] = [];
  if (lim) {
    const mid = (ny - 1) >> 1;
    rows.push(mid);
    for (let k = 1; k < ny; k++) {
      if (mid + k < ny) rows.push(mid + k);
      if (mid - k >= 0) rows.push(mid - k);
    }
  } else for (let iy = 0; iy < ny; iy++) rows.push(iy);
  const seq: number[] = [];
  if (lim && nearAt) {
    const cols: { ix: number; near: number }[] = [];
    for (let ix = 0; ix < nx; ix++) cols.push({ ix, near: nearAt((2 * (ix + 0.5)) / nx - 1) });
    cols.sort((p, q) => p.near - q.near || p.ix - q.ix);
    for (const c of cols) for (const iy of rows) seq.push(iy * nx + c.ix);
  } else for (const iy of rows) for (let ix = 0; ix < nx; ix++) seq.push(iy * nx + ix);
  // 見切る本数: 割合が上限を超える最小の本数（rateFrame と同じ「本数 ÷ 全部 > 上限」で決める）
  const over = (v: number) => {
    let c = Math.max(0, Math.floor(v * n));
    while (c / n <= v) c++;
    return c;
  };
  const maxNear = lim ? over(lim.nearWall) : Infinity;
  const maxBlock = lim ? over(lim.block) : Infinity;
  const maxWin = lim ? over(lim.win) : Infinity;
  const maxFore = lim ? over(lim.foreAll) : Infinity;
  const maxGlass = lim ? over(lim.glass) : Infinity;
  const maxWall = lim ? over(lim.wall) : Infinity;
  const maxSan = lim ? over(lim.sanitary) : Infinity;
  shotCost.frames++;
  {
    for (const ri of seq) {
      const iy = Math.floor(ri / nx);
      const ix = ri - iy * nx;
      const sy = 1 - (2 * (iy + 0.5)) / ny; // 上が +1
      shotCost.rays++;
      const sx = (2 * (ix + 0.5)) / nx - 1;
      d.set(dir.x + right.x * sx * tanH, sy * tanV + tilt, dir.z + right.z * sx * tanH).normalize();
      const info = sc.ray.hit ? sc.ray.hit(pos, d, FAR) : null;
      const hit = info ? info.dist : sc.ray(pos, d, FAR);
      let tWin = Infinity;
      let graze = 1;
      for (const w of sc.wins) {
        const t = rayWin(pos, d, w);
        if (t < tWin) {
          tWin = t;
          graze = winGrazing(d, w);
        }
      }
      if (leaves.length) {
        let tLeaf = Infinity;
        for (const l of leaves) tLeaf = Math.min(tLeaf, rayWin(pos, d, l));
        if (tLeaf < 2.0 && tLeaf < hit - 0.15) st.glass++;
      }
      const eyeBand = Math.abs(sy) < 0.4;
      const third = sx < -1 / 3 ? -1 : sx > 1 / 3 ? 1 : 0;
      let dist = hit;
      let nearSide = false;
      /** この光線が主役（家具・窓の外・階段・吹抜・玄関戸・アクセントの壁）に当たったか */
      let subj = false;
      // 当たった点の高さ（浅い角度の視線は、床の仕上げの厚み 1〜2cm の違いで距離が大きく変わるので、距離ではなく高さで床・天井を見分ける）
      const hy = pos.y + d.y * hit;
      const hx = pos.x + d.x * hit;
      const hz = pos.z + d.z * hit;
      const furn = (cls: FurnClass, t: number, top: number, hood = false, sanitary = false) => {
        // トイレ・浴室の器具は、主役にも手前の家具にも数えない（写っていること自体が出せない理由）
        if (sanitary) {
          st.sanitary++;
          return;
        }
        if (sc.own && t > 1.5) {
          const fx = pos.x + d.x * t;
          const fz = pos.z + d.z * t;
          if (!inPoly(fx, fz, sc.own) && distToPoly(fx, fz, sc.own) > 0.4) {
            st.beyond++;
            return;
          }
        }
        st.furn++;
        subj = true;
        furnDistOf[ri] = Math.min(t, 8);
        furnWOf[ri] = Math.max(0.2, Math.min(1, (t - 0.7) / 1.8));
        if (iy === ny - 1 && t < 2.2) cutN++;
        if (cls !== 'other') st[cls]++;
        const by = pos.y + d.y * t - sc.floorY;
        if (t < 1.5) st.foreAll++;
        if (t < 2.6 && top <= 0.95 && sy < -1 / 3) st.fore++;
        // レンジフードは頭の上の物（目の高さをふさぐ物には数えない）
        if (!hood && t < 1.6 && by >= 0.9 && by <= 1.7) st.block++;
      };
      const wall = () => {
        st.wall++;
        if (hit < 1.3) st.nearWall++;
        if (hit < 2.0) nearSide = true;
      };
      /**
       * 窓を通って外へ。ただし、すぐ横（1.1m 以内）の窓は、ガラスと枠の大写しになるだけなので、壁に張り付いたのと同じに数える。
       * 真横からなめるように見る窓（壁の面と視線の角度が約 20° 未満）も、外の景色ではなく壁として数える
       */
      const win = () => {
        if (tWin < 1.1) {
          dist = tWin;
          st.wall++;
          st.nearWall++;
          nearSide = true;
          return;
        }
        if (graze < 0.34) {
          dist = tWin;
          st.wall++;
          st.graze++;
          if (tWin < 2.0) nearSide = true;
          return;
        }
        dist = Math.max(hit, 8);
        st.win++;
        subj = true;
      };
      /**
       * 階段・玄関戸・アクセントの壁は見せ場だが、カメラのすぐ横・すぐ前で目の高さをふさぐと、壁に張り付いたのと同じ絵になる
       * （階段の側板・ささら・戸の板の大写し）。足元の段は、手前の低い家具と同じでふさがない
       */
      const nearSolid = () => {
        if (hy - sc.floorY < 0.9) return;
        if (hit < 1.3) st.nearWall++;
        if (hit < 2.0) nearSide = true;
      };
      if (info) {
        // ---- 3D から作った光線: 当たった物の材質で分ける ----
        const key = info.key;
        if (tWin < hit - 0.08) win();
        else if (key.startsWith('o:') && hit >= 1.6 && !(sc.room && inPoly(hx, hz, sc.room) && distToPoly(hx, hz, sc.room) > 0.45 && !sc.outdoor?.some((h) => inPoly(hx, hz, h)))) {
          // 外構の木の枝葉（中庭・テラスの木）が、ガラスの向こうに見えている = 窓の外の緑。
          // 部屋の中まで枝が出ている分・カメラのすぐ前の分は、下の家具と同じ決まり（目の高さをふさぐ物・手前を埋める物）で数える。
          // 枝葉の範囲は 0.3m の升目なので、窓の際に掛かる升目（壁から 0.45m まで）は外の木として扱う
          dist = Math.max(hit, 8);
          st.win++;
          subj = true;
        } else if (KEY_FURN.test(key) && hy - sc.floorY >= 0.03) {
          let cls = furnClass(key);
          if (cls !== 'bed' && cls !== 'green' && sc.beds?.some((b) => hx > b.minX && hx < b.maxX && hz > b.minZ && hz < b.maxZ && hy < b.y1)) cls = 'bed';
          const h = hy - sc.floorY;
          if (d.y < 0 && hit < SLAB_NEAR && h >= 0.64 && h <= 1.0 && /wood|table|counter|stoneTop|stainless|screen/i.test(key)) st.slab!++;
          if (hit < FRIDGE_NEAR && /fridge/.test(key)) st.fridge!++;
          furn(cls, hit, h, /hood/i.test(key), key.startsWith('f:') && !!sc.sanitaryRooms?.some((r) => inPoly(hx, hz, r)));
        } else if (hy < sc.floorY - 0.3 || hy > sc.ceilY + 0.3) {
          // 下の階・上の階まで視線が抜けている（吹抜・階段の口）
          st.open++;
          subj = true;
        } else if (KEY_FLOOR.test(key)) st.floor++;
        else if (KEY_CEIL.test(key)) st.ceil++;
        else if (KEY_STAIRS.test(key)) {
          st.stairs++;
          if (hit < STAIRS_NEAR) st.stairsNear++;
          subj = true;
          nearSolid();
        }
        // 建物の側の木（造り付けの棚・カウンター）は造作
        else if (key === 'b:f.wood') furn('wood', hit, hy - sc.floorY);
        else if (key === 'b:ext.door' || (sc.entry && Math.hypot(hx - sc.entry.x, hz - sc.entry.z) < sc.entry.r && hy - sc.floorY < 2.3)) {
          st.door++;
          subj = true;
          nearSolid();
        }
        // アクセントの壁（石目・タイル）は、何も無い壁には数えない
        else if (key === 'b:int.accent') {
          st.accent++;
          subj = true;
          nearSolid();
        } else wall();
      } else {
        // ---- 距離だけの光線: 当たった点の位置と、図面のデータから分ける ----
        // 床・天井を通る距離（光線の関数が床や天井を持たないときも、高さで決める）
        const tFloor = d.y < -1e-6 ? (sc.floorY - pos.y) / d.y : Infinity;
        const tCeil = d.y > 1e-6 ? (sc.ceilY - pos.y) / d.y : Infinity;
        let tBox = Infinity;
        let box: FrameBox | null = null;
        for (const b of boxes) {
          const t = rayBox(pos, d, b);
          if (t < tBox) {
            tBox = t;
            box = b;
          }
        }
        if (box && tBox <= hit + 0.06 && tBox <= tFloor + 0.02 && tBox <= tCeil + 0.02) {
          dist = tBox;
          furn(box.cls, tBox, box.y1 - sc.floorY, !!box.hood, !!box.sanitary);
        } else if (tWin <= hit + 0.08 && tWin < tFloor && tWin < tCeil) {
          // 距離だけの光線は、窓のある壁で止まる（窓の所で壁に当たる = 窓を見ている）
          win();
        } else if (d.y < 0 && hy <= sc.floorY + 0.08) {
          // 床まで届いた。吹抜・下り階段の口なら下の階へ抜ける
          const fx = pos.x + d.x * tFloor;
          const fz = pos.z + d.z * tFloor;
          dist = tFloor;
          if (hy < sc.floorY - 0.3 && sc.floorHoles.some((h) => inPoly(fx, fz, h))) {
            st.open++;
            subj = true;
            dist = hit;
          } else if (sc.stairs.some((r) => fx > r.minX && fx < r.maxX && fz > r.minZ && fz < r.maxZ)) {
            st.stairs++;
            if (tFloor < STAIRS_NEAR) st.stairsNear++;
            subj = true;
          } else st.floor++;
        } else if (d.y > 0 && hy >= sc.ceilY - 0.08) {
          const cx = pos.x + d.x * tCeil;
          const cz = pos.z + d.z * tCeil;
          dist = tCeil;
          if (hy > sc.ceilY + 0.3 && sc.ceilHoles.some((h) => inPoly(cx, cz, h))) {
            st.open++;
            subj = true;
            dist = hit;
          } else st.ceil++;
        } else if (sc.stairs.some((r) => hx > r.minX + 0.06 && hx < r.maxX - 0.06 && hz > r.minZ + 0.06 && hz < r.maxZ - 0.06)) {
          st.stairs++;
          if (hit < STAIRS_NEAR) st.stairsNear++;
          subj = true;
          nearSolid();
        } else if (sc.entry && Math.hypot(hx - sc.entry.x, hz - sc.entry.z) < sc.entry.r && hy - sc.floorY < 2.3) {
          st.door++;
          subj = true;
          nearSolid();
        } else wall();
      }
      if (third !== 0) {
        sideN++;
        if (nearSide) third < 0 ? sideL++ : sideR++;
      } else {
        midN++;
        if (subj) midS++;
      }
      if (eyeBand) {
        depthOf[ri] = Math.min(dist, 8);
        depthN++;
        if (ix === 0) edgeN++;
      }
      if (lim && (st.nearWall >= maxNear || st.block >= maxBlock || st.win >= maxWin || st.foreAll >= maxFore || st.glass >= maxGlass || st.wall >= maxWall || st.sanitary >= maxSan)) {
        shotCost.gaveUp++;
        return null;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    furnDistSum += furnDistOf[i];
    st.furnW += furnWOf[i];
    depthSum += depthOf[i];
  }
  for (let iy = 0; iy < ny; iy++) {
    leftSum += depthOf[iy * nx];
    rightSum += depthOf[iy * nx + nx - 1];
  }
  // 下の縁から上へ続く、手前の家具のかたまり（列ごとに、下の行から家具が途切れるまで）
  let cropN = 0;
  for (let ix = 0; ix < nx; ix++) {
    for (let iy = ny - 1; iy >= 0; iy--) {
      const t = furnDistOf[iy * nx + ix];
      if (!(t > 0 && t < 2.6)) break;
      cropN++;
    }
  }
  st.crop = cropN / n;
  st.mid = midN ? midS / midN : 0;
  // 便器・浴槽: 格子の光線の間に落ちていても、箱を狙った光線が届けば「写っている」。
  // 狙うのは、細かい格子で数えるときだけ（選ばれるカットは、どれも細かい格子で数え直す。粗い格子は見直す順を決めるだけなので、狙う光線を使わない）
  if (!st.sanitary && ny >= 8 && sans.length && sanitarySeen(sc, sans, pos, dir, right, tilt, tanH, tanV)) st.sanitary = 1;
  st.furnDist = st.furn ? furnDistSum / st.furn : 0;
  st.furnW /= n;
  st.cut = cutN / nx;
  for (const k of ['win', 'wall', 'graze', 'nearWall', 'floor', 'ceil', 'furn', 'fit', 'seat', 'bed', 'wood', 'tv', 'green', 'stairs', 'stairsNear', 'open', 'door', 'beyond', 'glass', 'accent', 'fore', 'foreAll', 'block', 'sanitary', 'slab', 'fridge'] as const) st[k] = (st[k] ?? 0) / n;
  st.sideWall = sideN ? Math.max(sideL, sideR) / (sideN / 2) : 0;
  st.depth = depthN ? depthSum / depthN : 0;
  st.left = edgeN ? leftSum / edgeN : 0;
  st.right = edgeN ? rightSum / edgeN : 0;
  return st;
}

/**
 * 横長の高窓・細い窓が画面に占める割合を、窓の形から求める。
 * 格子の光線は行の間が空いているので（細かい格子でも、3.5m 先で縦に約 0.5m おき）、高さ 0.5m ほどの高窓は、行の間に落ちて
 * 「窓が写っていない」と数えられることがある。見かけの高さが格子の 2 行に満たない窓だけ、窓を横に 4 つに割った真ん中へ光線を飛ばし、
 * 届いた分の見かけの面積を足す（大きな窓は格子で数えた値のほうが確か）。真横からなめる窓・すぐ横の窓は、格子と同じ決まりで数えない
 */
export function thinWindowShare(sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number, ny = 9): number {
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const rx = -dir.z;
  const rz = dir.x;
  const d = new THREE.Vector3();
  let sum = 0;
  for (const w of sc.wins) {
    const mx = (w.ax + w.bx) / 2;
    const mz = (w.az + w.bz) / 2;
    const dm = (mx - pos.x) * dir.x + (mz - pos.z) * dir.z;
    if (dm < 1.1 || dm > 12) continue;
    // 見かけの高さ（画面の縦に対する割合）が、格子の 2 行より大きい窓は、格子に任せる
    const hShare = (w.y1 - w.y0) / dm / (2 * tanV);
    if (hShare >= 2 / ny) continue;
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const y = (w.y0 + w.y1) / 2;
    for (let k = 0; k < 4; k++) {
      const t = (k + 0.5) / 4;
      d.set(w.ax + (w.bx - w.ax) * t - pos.x, y - pos.y, w.az + (w.bz - w.az) * t - pos.z);
      const depth = d.x * dir.x + d.z * dir.z;
      if (depth < 1.1) continue;
      const sx = (d.x * rx + d.z * rz) / depth / tanH;
      const sy = (d.y / depth - tilt) / tanV;
      if (Math.abs(sx) > 1 || Math.abs(sy) > 1) continue;
      const L = d.length();
      d.multiplyScalar(1 / L);
      const g = winGrazing(d, w);
      if (g < 0.34) continue;
      shotCost.rays++;
      shotCost.aimed++;
      if (sc.ray(pos, d, FAR) < L - 0.1) continue;
      // 小片（幅 len/4 × 高さ）の見かけの面積。斜めに見るほど幅が縮む
      sum += (((len / 4) * g) / depth / (2 * tanH)) * Math.min(1, (w.y1 - w.y0) / depth / (2 * tanV));
    }
  }
  return Math.min(1, sum);
}

/**
 * 便器・浴槽の箱が、この構図に写っているか。箱の天面の真ん中と 4 隅（少し内側）を狙って光線を飛ばし、
 * 画面の中にあって、途中で何にもさえぎられずに届けば写っている（遠くの小さな写り込みは、格子の光線の間に落ちる）
 */
function sanitarySeen(sc: FrameScene, sans: FrameBox[], pos: THREE.Vector3, dir: THREE.Vector3, right: THREE.Vector3, tilt: number, tanH: number, tanV: number): boolean {
  const d = new THREE.Vector3();
  for (const b of sans) {
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const ex = (b.maxX - b.minX) * 0.35;
    const ez = (b.maxZ - b.minZ) * 0.35;
    const y = b.y1 - 0.02;
    for (const [x, z] of [
      [cx, cz],
      [cx - ex, cz - ez],
      [cx + ex, cz - ez],
      [cx - ex, cz + ez],
      [cx + ex, cz + ez],
    ]) {
      d.set(x - pos.x, y - pos.y, z - pos.z);
      const depth = d.x * dir.x + d.z * dir.z;
      if (depth < 0.3) continue;
      const sx = (d.x * right.x + d.z * right.z) / depth / tanH;
      const sy = (d.y / depth - tilt) / tanV;
      if (Math.abs(sx) > 1 || Math.abs(sy) > 1) continue;
      const L = d.length();
      d.multiplyScalar(1 / L);
      shotCost.rays++;
      shotCost.aimed++;
      if (sc.ray.hit) {
        if (sc.ray.hit(pos, d, FAR).dist >= L - 0.12) return true;
      } else {
        if (sc.ray(pos, d, FAR) < L - 0.12) continue;
        if (!sc.boxes.some((o) => !o.sanitary && rayBox(pos, d, o) < L - 0.12)) return true;
      }
    }
  }
  return false;
}

/** 天板・冷蔵庫を「手前の大写し」に数える距離（m） */
const SLAB_NEAR = 3.4;
const FRIDGE_NEAR = 3.6;

/**
 * 画面の上の縁で、照明の笠（ペンダント）・レンジフードが切れている幅の割合（0〜1）。上の縁のすぐ内側に光線を横に並べて数える。
 * 笠が縁で切れると、天井から黒や白のかたまりが垂れたように見える（コードだけが縁を横切るのは普通の写真と同じなので数えない）。
 * 材質の付いた光線（3D から作った光線）が要る。無ければ 0
 */
export function topCutShare(sc: FrameScene, pos: THREE.Vector3, dir: THREE.Vector3, tilt: number, vfov: number, aspect: number, n = 30): number {
  if (!sc.ray.hit) return 0;
  const tanV = Math.tan((vfov * Math.PI) / 360);
  const tanH = tanV * aspect;
  const d = new THREE.Vector3();
  let c = 0;
  for (let i = 0; i < n; i++) {
    const sx = (2 * (i + 0.5)) / n - 1;
    d.set(dir.x - dir.z * sx * tanH, 0.985 * tanV + tilt, dir.z + dir.x * sx * tanH).normalize();
    shotCost.rays++;
    const h = sc.ray.hit(pos, d, 5);
    if (h.dist < 5 && /^f:.*(shade|hood)/i.test(h.key)) c++;
  }
  return c / n;
}

/** 階段がこれより近い（m）と「大写し」に数える（FrameStats.stairsNear） */
const STAIRS_NEAR = 2.4;

/** 採点の目的（部屋の種類）。主役に数える物が違う。atrium = 吹抜に面したホールから、吹抜を見下ろすカット */
export type FrameGoal = 'ldk' | 'bedroom' | 'study' | 'entry' | 'atrium' | 'room';

export interface FrameRating {
  /** 高いほど良い構図 */
  score: number;
  /** お客様に出してよい構図か（主役があり、何も無い壁・窓の外・手前の家具で埋まっていない） */
  ok: boolean;
  /** 出せない理由（点検用） */
  why: string;
  /** 主役（家具・窓の外・階段・吹抜）が画面に占める割合 */
  content: number;
}

/**
 * 画面の内訳から構図を採点する。
 *  - 主役: 窓の外（3 割まで）・家具と設備（手前すぎない物）・階段・吹抜。部屋の種類ごとに、無いと困る物がある（寝室のベッド、書斎の机）
 *  - 減点: 何も無い壁（4 割を超えた分）・カメラのすぐ横の壁・目の高さをふさぐ物・窓の外ばかり・手前の家具が画面を埋める
 *  - 加点: 手前の下 1/3 に低い家具（天板・ソファの背・食卓）が少し入る（御社のご提案パースの 8 割）
 */
export function rateFrame(st: FrameStats, goal: FrameGoal): FrameRating {
  // 窓の外は 15% までを主役に数え、それを超えた分は軽く（窓の外ばかりの絵が、家具の見える絵に勝たないように）
  const winC = Math.min(st.win, 0.15) + Math.min(Math.max(0, st.win - 0.15), 0.15) * 0.35;
  // 玄関戸だけ・アクセントの壁だけでは主役にならない（少しだけ数える）
  const content = winC + Math.min(st.furnW, 0.3) + Math.min(st.stairs, 0.2) + Math.min(st.open, 0.2) + Math.min(st.door, 0.04) + Math.min(st.accent, 0.05);
  let score = content * 12 + st.depth * 0.45;
  score -= Math.max(0, st.wall - 0.38) * 14;
  score -= st.nearWall * 18;
  score -= Math.max(0, st.sideWall - 0.5) * 3;
  score -= st.block * 22;
  score -= Math.max(0, st.win - 0.42) * 12;
  score -= Math.max(0, st.foreAll - 0.22) * 14;
  score -= st.glass * 5;
  // 家具が画面の下の縁で切れる（家具の真上・すぐ後ろから撮った絵）。LDK は、手前に低い家具が少し入るのが御社の構図なので軽く
  // 寝室は重く: ベッドが下の縁で切れた絵より、一歩引いてベッドの全体が入る絵
  score -= st.cut * (goal === 'ldk' ? 1.4 : goal === 'bedroom' ? 4.5 : 2.6);
  if (goal === 'ldk') score += Math.min(st.fore, 0.1) * 3;
  // LDK は、少し離れて全体が見える家具（キッチン・食卓・ソファ）が画面にしっかり入るほど、暮らしが伝わる（壁と窓に、ソファの背だけが写る絵にしない）
  if (goal === 'ldk') score += Math.min(st.furnW, 0.25) * 6;
  // 寝室: ベッドは少し離れて全体が見える方が良い
  if (goal === 'bedroom') score += Math.min(Math.max(0, st.furnDist - 1.6), 1.4) * 1.2;
  // 見えている主役の種類（LDK はキッチン・食卓・ソファ・窓・階段が 1 枚に入るほど、その家の暮らしが伝わる）
  // （しきい値ちょうどで 1 種類と数えると、端に少し写っただけの物で点が跳ねる。しきい値で半分、その 2 倍で 1 種類）
  const kind = (v: number, th: number) => Math.min(1, v / (th * 2));
  const kinds = [kind(st.fit, 0.025), kind(st.wood, 0.02), kind(st.seat, 0.02), kind(st.win, 0.05), kind(st.stairs + st.open, 0.03), kind(st.bed, 0.03)].sort((p, q) => q - p);
  score += kinds.slice(0, goal === 'ldk' ? 4 : 2).reduce((p, q) => p + q, 0) * (goal === 'ldk' ? 0.9 : 0.6);
  let why = '';
  const fail = (s: string) => {
    if (!why) why = s;
  };
  if (st.sanitary > 0) fail('便器・浴槽が写る');
  if (content < 0.1) fail('主役なし');
  // 小さな部屋は壁が多くなる。主役がしっかり写っていれば、壁は 7 割近くまで許す
  // 寝室の低いベッド（頭板なし。御社の建った家の形）は、頭板の分だけ壁が広く写る。ベッドがしっかり写っていれば、その分（5%）だけ壁を許す
  // （頭板のあるベッドのときに撮れていた寝室が、形を変えただけで撮れなくならないように）
  const lowBed = goal === 'bedroom' && st.bed >= 0.06 && !(globalThis as { __NO_WHITE_BEDROOM?: boolean }).__NO_WHITE_BEDROOM ? 0.05 : 0;
  if (st.wall > 0.55 + lowBed + Math.min(0.13, Math.max(0, content - 0.15) * 0.9)) fail('何も無い壁が大半');
  if (st.nearWall > 0.2) fail('壁に張り付き');
  // 画面の左右どちらかの 1/3 の半分より多くを、近い壁（2m 以内）が占め、何も無い壁が全体の 4 割を超える絵（壁のへりで片側が埋まり、主役が細いすき間に押し込まれる）
  if (st.sideWall > 0.5 && st.wall > 0.4) fail('画面の片側が壁');
  if (st.block > 0.07) fail('目の高さをふさぐ物');
  if (st.win > 0.58) fail('窓の外だけ');
  if (st.foreAll > 0.36) fail('手前の家具が画面を埋める');
  if (st.depth < 1.7) fail('見通しが無い');
  // すぐ目の前（2.4m 以内）の階段が画面を占める絵は、段板・側板の大写しになる（階段は、一歩引いて全体が見える所から撮る）。
  // 玄関〜ホールは階段が主役なので 1 割まで、ほかの部屋は 2 割まで
  if (st.stairsNear > (goal === 'entry' ? 0.1 : 0.2)) fail('階段が近すぎる');
  // すぐ手前の閉じたガラス戸ごしの絵は出さない（戸の框が画面を割り、向こうがかすむ。写真なら、戸を開けるか、戸の向こうへ進んで撮る）
  if (st.glass > 0.3) fail('ガラス戸ごし');
  // 寝室の布（掛け布団・枕）はベッド
  if (goal === 'bedroom' && st.bed + st.seat < 0.04) fail('ベッドが写らない');
  // ベッドのすぐ後ろ・真上から撮ると、掛け布団が画面の下半分を埋める（下の縁から続く手前の家具が 2 割超、または横幅の 6 割超が下の縁で切れる）
  if (goal === 'bedroom' && (st.cut > 0.6 || st.crop > 0.2)) fail('ベッドが下の縁で切れる');
  // 窓の写らない寝室は、壁が半分を超えたら出さない（ベッドと壁だけの絵は、部屋の良さが伝わらない）
  if (goal === 'bedroom' && st.win < 0.02 && st.wall > 0.5) fail('窓が無く壁が大半');
  if (goal === 'study' && st.wood < 0.03) fail('机が写らない');
  if (goal === 'ldk' && st.furnW < 0.03) fail('家具が写らない');
  // 玄関〜ホールは、階段・吹抜・造作（下足入れ・カウンター）・アクセントの壁のどれかが見えること。窓だけなら、奥行きのある見通しが要る
  if (goal === 'entry' && st.stairs + st.open + st.fit + st.wood + st.accent + st.green < 0.05 && !(st.win >= 0.08 && st.depth >= 3)) fail('見せる物が無い');
  // 玄関〜ホールは狭いので、壁が半分近くを占める向き・すぐ先が壁の向きは、階段が写っていても絵にならない
  if (goal === 'entry' && st.wall > 0.45) fail('何も無い壁が大半');
  if (goal === 'entry' && st.nearWall > 0.12) fail('壁に張り付き');
  if (goal === 'entry' && st.depth < 2.2) fail('見通しが無い');
  // 吹抜を見下ろすホール: 吹抜（下の階・上の空間）が画面の 1 割以上に写り、壁が半分強まで・すぐ横の壁が 12% まで
  if (goal === 'atrium' && st.open < 0.1) fail('吹抜が写らない');
  if (goal === 'atrium' && st.wall > 0.55) fail('何も無い壁が大半');
  if (goal === 'atrium' && st.nearWall > 0.12) fail('壁に張り付き');
  if (goal === 'bedroom') score += Math.min(st.furnW, 0.2) * 8 + Math.min(st.win, 0.12) * 8 - Math.max(0, st.crop - 0.1) * 10;
  // 個室は、画面の真ん中 1/3 に主役（ベッド・机・窓）がある絵を選ぶ（主役が左右の端に寄って、真ん中が何も無い壁の絵にしない）
  if (goal === 'bedroom' || goal === 'study' || goal === 'room') score += Math.min(st.mid, 0.5) * 2;
  if (goal === 'entry') score -= st.stairsNear * 8;
  if (goal === 'atrium') score += Math.min(st.open, 0.3) * 14 + Math.min(st.win, 0.15) * 6;
  if (goal === 'study') score += Math.min(st.wood, 0.15) * 8;
  if (goal === 'entry') score += Math.min(st.stairs + st.open, 0.2) * 14 + Math.min(st.fit + st.wood, 0.15) * 6 + Math.min(st.door, 0.08) * 4;
  return { score, ok: !why, why, content };
}

/**
 * 画面の主役（割合の大きい順。点検・説明文用の言葉）。
 * @param place 部屋の種類。寝室の布（掛け布団・枕・ヘッドボードの張り地）はベッド、寝室と個室の白い造作は収納、木の物は机・棚と呼ぶ
 *   （寝室のカットの主役が「キッチン・造作」「食卓・机・棚」「ソファ・椅子」にならないように）
 */
export function frameSubjects(st: FrameStats, place: 'living' | 'bedroom' | 'other' = 'living'): string[] {
  const bedroom = place === 'bedroom';
  const list: [string, number][] = [
    ['窓の外', st.win],
    [place === 'living' ? 'キッチン・造作' : '造作・収納', st.fit],
    ['ソファ・椅子', bedroom ? 0 : st.seat],
    [place === 'living' ? '食卓・机・棚' : '机・棚', st.wood],
    ['ベッド', st.bed + (bedroom ? st.seat : 0)],
    ['テレビ', st.tv * 2],
    ['階段', st.stairs],
    ['吹抜', st.open],
    ['玄関戸', st.door * 2],
    ['植物', st.green],
  ];
  return list
    .filter(([, v]) => v >= 0.03)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
}
