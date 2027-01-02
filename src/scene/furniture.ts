/**
 * 家具・設備の自動配置
 * 部屋の種類と開口部（窓・ドア）の位置から、壁際の空いている場所に配置する。
 */
import * as THREE from 'three';
import { withStepBlocks } from '../core/skipFloor';
import { openCourtyards } from '../core/courtyard';
import { excludedFromFloorArea, roomFloorOffsetMm, type BuildingModel, type BuiltinVariant, type Floor, type Room, type FurnitureItem, type FurnitureKind, type Opening, type Wall, type Vec2, type JoinerySpec } from '../core/types';
import { mergeIntervals, pointInPolygon, subtractIntervals } from '../core/geometry';
import { isShaftName, isSpecialRoomName } from '../parser/labels';
import { largestInnerRect, rectsMinus, type Rect } from '../core/rects';
import { faultsOk, furnitureFaults, isElevatorRoom, itemFaults, FIT_SKIP, type FurnitureFault } from '../core/furnitureFit';
import { MeshBuilder, NoMesh, topClip, type ClipPlane, type CushionShape, V } from './meshBuilder';
import { MM, stairVoidsFor } from './building';
import { leafSpray, type SprayLook } from './plants3d';
import { focusOn } from '../core/focusSwitches';
import { mulberry32 } from '../styles/noise';
import { drawJoinery, drawOutlet } from './joinery3d';
import { joineryBounds, joineryParts } from '../core/joinery';
import { BUILDER_SPECS, effectiveOpening, type BuilderSpec } from '../styles/spec';

export type Side = 'n' | 's' | 'e' | 'w';
type V3 = THREE.Vector3;

export interface LightPoint {
  pos: V3;
  kind: 'ceiling' | 'pendant' | 'lamp';
  roomId: string;
}

/** 壁沿いの局所座標系: u = 壁に沿う方向, v = 壁から室内へ */
/** 家具の占有範囲（カメラ位置の衝突判定に使う） */
export interface Footprint {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  /** 底の高さ（ワールド座標）。床に接している家具の接地影に使う。吊戸棚・レンジフードなど浮いているものは床より上 */
  baseY?: number;
  /** 点検用: 置いた物の材質キー */
  key?: string;
}
let currentOcc: Footprint[] | null = null;

/** 平面図に描く家具の外形（ワールド座標 m。x-z 平面） */
export interface PlanItem {
  key: string;
  shape: 'box' | 'circle';
  cx: number;
  cz: number;
  /** box: 幅（along 方向）・奥行（inward 方向）と向き */
  w: number;
  d: number;
  ax: number;
  az: number;
  /** circle: 半径 */
  r: number;
  /** 上端の高さ（重ね順に使う） */
  top: number;
  roomId: string;
}
let currentPlan: PlanItem[] | null = null;

/** 実物の 3D モデル（Poly Haven・CC0。public/models）を置く位置 */
export type ModelId = 'potted_plant_02' | 'potted_plant_04' | 'modern_arm_chair_01' | 'coffee_table_round_01' | 'side_table_01' | 'ceramic_vase_01' | 'modern_ceiling_lamp_01';
export interface ModelPlacement {
  id: ModelId;
  pos: V3;
  /** Y 軸まわりの回転（ラジアン） */
  rotY: number;
  /** 目標の高さ (m)。モデルの大きさから倍率を決める */
  height: number;
  /** 'top' = 上端を pos に合わせる（天井から吊るペンダント）。既定は底面 */
  anchor?: 'top' | 'bottom';
}
/** 後から届くラウンジチェアの置き場所の印（内観のカットで、肘掛けだけが画面の縁にのぞく絵を避ける） */
export const CHAIR_KEY = 'f.lateChair';
let currentModels: ModelPlacement[] = [];
let currentRoomId = '';
/**
 * 部屋ごとの小物の数。数えるのは、鉢・室内の木・天板の上の枝もの（plant）と、ナイトテーブルの灯り。
 * 御社のご提案パースは 1 室 0〜3 点（docs/HOMELANDICK_STYLE.md 8 章「物を減らす」）。自動で足す物は、この数を見て 3 点までにする。
 * 数えない物: 机の画面・テレビ・洗面の水栓と鏡（家具・設備の一部）、造作の本棚の本（設計として描かれた物）
 */
let currentProps = new Map<string, number>();
/** 1 室に置く小物の上限 */
export const PROP_MAX = 3;
const propCount = (roomId = currentRoomId) => currentProps.get(roomId) ?? 0;
const addProp = (n = 1) => currentProps.set(currentRoomId, propCount() + n);
/** 大きい鉢は 1 邸に 1 つ（LDK か玄関）。置いた部屋の id。図面に植物の記号がある家は、その記号だけ（自動では足さない） */
let housePot: string | null = null;
let potLocked = false;
/** 玄関の鉢は、LDK に鉢を置かなかったときだけ（全部の部屋を置き終えてから決める） */
let pendingEntrancePot: { roomId: string; run: () => void } | null = null;
/** 輪切りのとき: 家全体で決めた「鉢を置く部屋」（undefined = 指定なし、null = どこにも置かない） */
let potOnly: string | null | undefined;
/** この部屋に、自動の大きい鉢を置いてよいか（1 邸 1 鉢・小物 3 点まで） */
const mayPot = () => !potLocked && !housePot && propCount() < PROP_MAX && (potOnly === undefined || potOnly === currentRoomId);
/** 平面図に描かない部材（照明・小物・水栓など） */
const PLAN_SKIP = new Set(['f.lamp', 'f.lampShade', 'f.leaf', 'f.chrome', 'f.screen', 'f.hood', 'f.white', 'f.metal']);

class Frame {
  constructor(
    readonly mb: MeshBuilder,
    readonly origin: V3,
    readonly along: V3,
    readonly inward: V3,
  ) {}
  /** u: 中心位置（壁に沿う）, v: 壁からの距離, w: 幅, d: 奥行, y0: 下端, h: 高さ */
  box(key: string, u: number, v: number, w: number, d: number, y0: number, h: number) {
    const c = this.origin.clone().addScaledVector(this.along, u).addScaledVector(this.inward, v + d / 2);
    c.y = this.origin.y + y0;
    // 布・寝具・天板は角を丸めて、CG らしい硬い稜線を避ける
    const soft = key === 'f.fabric' || key === 'f.fabric2' || key === 'f.bedding';
    const minDim = Math.min(w, d, h);
    if (soft && minDim > 0.03) this.mb.roundedBox(key, c, this.along, w, h, d, Math.min(0.06, minDim * 0.3), 3);
    else if ((key === 'f.wood' || key === 'f.counter' || key === 'f.cabinet') && minDim > 0.02) this.mb.roundedBox(key, c, this.along, w, h, d, Math.min(0.006, minDim * 0.25), 1);
    else this.mb.box(key, c, this.along, w, h, d);
    if (currentPlan && !PLAN_SKIP.has(key) && w >= 0.12 && d >= 0.12 && y0 < 1.2) {
      currentPlan.push({ key, shape: 'box', cx: c.x, cz: c.z, w, d, ax: this.along.x, az: this.along.z, r: 0, top: y0 + h, roomId: currentRoomId });
    }
    if (currentOcc && y0 + h > 0.3 && key !== 'f.rug') {
      const ex = Math.abs(this.along.x) * w / 2 + Math.abs(this.inward.x) * d / 2;
      const ez = Math.abs(this.along.z) * w / 2 + Math.abs(this.inward.z) * d / 2;
      currentOcc.push({ minX: c.x - ex, maxX: c.x + ex, minZ: c.z - ez, maxZ: c.z + ez, maxY: y0 + h, baseY: this.origin.y + y0, key });
    }
  }
  cyl(key: string, u: number, v: number, r: number, y0: number, h: number, seg = 16) {
    const c = this.origin.clone().addScaledVector(this.along, u).addScaledVector(this.inward, v);
    if (currentPlan && !PLAN_SKIP.has(key) && r >= 0.1 && y0 < 1.2) currentPlan.push({ key, shape: 'circle', cx: c.x, cz: c.z, w: 0, d: 0, ax: 1, az: 0, r, top: y0 + h, roomId: currentRoomId });
    c.y = this.origin.y + y0;
    this.mb.cylinder(key, c, r, h, seg);
  }
  sphere(key: string, u: number, v: number, y: number, r: number, sy = 1) {
    const c = this.origin.clone().addScaledVector(this.along, u).addScaledVector(this.inward, v);
    c.y = this.origin.y + y;
    this.mb.sphere(key, c, r, 10, sy);
  }
  /** 布もののふくらみ（掛け布団・枕。角の丸みを指定する）。平面図・当たり判定には載せない（本体の箱が載せる） */
  soft(key: string, u: number, v: number, w: number, d: number, y0: number, h: number, r: number) {
    const c = this.origin.clone().addScaledVector(this.along, u).addScaledVector(this.inward, v + d / 2);
    c.y = this.origin.y + y0;
    this.mb.roundedBox(key, c, this.along, w, h, d, r, 4);
  }
  /**
   * ふくらみのあるクッション（ソファの座・背・置きクッション）。中心 (u, v)・中心の高さ y。w = 幅、t = 厚み、d = 奥行（立てるときは高さ）。
   *  - stand: 立てる（厚みが奥行の向き。ふくらみ crownTop が部屋側の面）
   *  - lean: 奥（壁側）へもたせ掛ける角度、yaw: 上から見た回り、roll: 横への傾き（ラジアン）
   *  - plan: 平面図・当たり判定に、同じ大きさの箱として載せる（座クッション）
   */
  cushion(key: string, u: number, v: number, y: number, w: number, t: number, d: number, o: CushionShape & { stand?: boolean; lean?: number; yaw?: number; roll?: number; plan?: boolean } = {}) {
    const c = this.point(u, v, y);
    const up = new THREE.Vector3(0, 1, 0);
    const basis = o.stand ? new THREE.Matrix4().makeBasis(this.along, this.inward, up) : new THREE.Matrix4().makeBasis(this.along, up, this.inward);
    const m = new THREE.Matrix4();
    if (o.lean) {
      // along のまわりに回すと、上端が壁側（−inward）へ倒れる向き
      const s = new THREE.Vector3().crossVectors(this.along, up).dot(this.inward) >= 0 ? -1 : 1;
      m.makeRotationAxis(this.along, s * o.lean);
    }
    if (o.roll) m.premultiply(new THREE.Matrix4().makeRotationAxis(this.inward, o.roll));
    if (o.yaw) m.premultiply(new THREE.Matrix4().makeRotationAxis(up, o.yaw));
    m.multiply(basis);
    m.setPosition(c);
    this.mb.cushion(key, m, w, t, d, o);
    if (!o.plan || o.stand) return;
    if (currentPlan) currentPlan.push({ key, shape: 'box', cx: c.x, cz: c.z, w, d, ax: this.along.x, az: this.along.z, r: 0, top: y + t / 2, roomId: currentRoomId });
    if (currentOcc && y + t / 2 > 0.3) {
      const ex = (Math.abs(this.along.x) * w) / 2 + (Math.abs(this.inward.x) * d) / 2;
      const ez = (Math.abs(this.along.z) * w) / 2 + (Math.abs(this.inward.z) * d) / 2;
      currentOcc.push({ minX: c.x - ex, maxX: c.x + ex, minZ: c.z - ez, maxZ: c.z + ez, maxY: y + t / 2, baseY: this.origin.y, key });
    }
  }
  /** 回転体（器・花器）: 断面 [半径, 高さ] の折れ線を軸のまわりに回す。y は底の高さ */
  lathe(key: string, u: number, v: number, y: number, profile: [number, number][], seg = 28) {
    const geo = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), seg);
    const c = this.point(u, v, y);
    this.mb.addGeometry(key, geo, new THREE.Matrix4().makeTranslation(c.x, c.y, c.z));
    geo.dispose();
  }
  point(u: number, v: number, y: number): V3 {
    const c = this.origin.clone().addScaledVector(this.along, u).addScaledVector(this.inward, v);
    c.y = this.origin.y + y;
    return c;
  }
}

interface RoomCtx {
  mb: MeshBuilder;
  R: { minX: number; maxX: number; minZ: number; maxZ: number };
  y: number;
  blocked: Record<Side, [number, number][]>;
  /** 腰壁・手すり壁（天端 1.5m 未満）の区間: 壁掛けのテレビは付けない */
  low?: Partial<Record<Side, [number, number][]>>;
  /** 壁の無い区間（L 字の部屋の続き・間仕切りの無い境）: 壁付けの家具は、壁のある所を先に探す */
  open?: Partial<Record<Side, [number, number][]>>;
  /** 通り口（戸・引戸・開口）の区間: 自動のキッチンは、戸に掛からない区間に収める */
  doors?: Partial<Record<Side, [number, number][]>>;
  windows: Record<Side, number>;
  lights: LightPoint[];
  room: Room;
  env: ItemEnv;
  /** 図面の記号から置いた家具の種類（自動配置はこれ以外を補う） */
  has: Set<FurnitureKind>;
  /** 図面から置いたキッチン（ダイニングの並びに使う） */
  planKitchen?: FurnitureItem;
  /** 図面から置いたソファ（ラグ・ローテーブル・テレビ台を周りに補う） */
  planSofas?: FurnitureItem[];
  /** この階で自動の洗面台・洗濯機を置く部屋（'*' = どの部屋にも置く。決まりを切ったとき） */
  wash?: WashPlan;
}

/** 家具を置くときの階の情報 */
interface ItemEnv {
  mb: MeshBuilder;
  y: number;
  ceilingY: number;
  lights: LightPoint[];
  /** この階の壁（自動で置いた家具が壁にめり込んだら押し戻す） */
  walls?: Wall[];
  /** この階と部屋（置く前に、部屋の外へ出ない・ほかの家具と重ならない・戸の前をふさがないかを確かめる。core/furnitureFit.ts） */
  floor?: Floor;
  room?: Room;
  /** この階の開口（キッチンの背面のタイルを、窓・戸のある壁に張らない） */
  openings?: Floor['openings'];
  /** 真上に上の階の床があるか（図面 mm。吹抜・階段の穴なら false。最上階は、いつも天井がある） */
  floorAbove?: (x: number, y: number) => boolean;
  /** 吊る照明の付く天井の高さ（この階の床から m）。真上が吹抜なら、吹抜の上の天井 */
  hangY?: (x: number, y: number) => number;
}

/** 決まりを切る（点検・テスト用）: globalThis.__NO_<名前> = true */
const off = (name: string) => !!(globalThis as Record<string, unknown>)[`__NO_${name}`];
/** この階に置いた家具（手修正の初期値・平面図に使う） */
let currentItems: FurnitureItem[] | null = null;
let itemSeq = 0;
/** この階に描かれた（手で置いた）ベッドの全部。並んだ 2 台の枕の数を決めるのに使う */
let floorBeds: FurnitureItem[] = [];
const DEG = 180 / Math.PI;

export const FURNITURE_LABEL: Record<FurnitureKind, string> = {
  kitchen: 'キッチン',
  dining: 'ダイニング',
  sofa: 'ソファ',
  coffeeTable: 'ローテーブル',
  tv: 'テレビ台',
  rug: 'ラグ',
  plant: '観葉植物',
  chair: 'チェア',
  bed: 'ベッド',
  nightstand: 'ナイトテーブル',
  desk: 'デスク',
  cabinet: '収納',
  bookshelf: '本棚',
  lowTable: '座卓',
  bath: '浴槽',
  mirror: '鏡',
  washstand: '洗面台',
  washer: '洗濯機',
  toilet: 'トイレ',
  shoeCabinet: '下駄箱',
  fridge: '冷蔵庫',
  cupboard: '背面収納',
  hanger: 'ハンガーパイプ',
  builtin: '造作家具',
};

/** キッチンの型（選択肢の表示名） */
export const KITCHEN_TYPES: [NonNullable<FurnitureItem['kitchenType']>, string][] = [
  ['peninsula', '対面ペニンシュラ（カウンタースタイル）'],
  ['island', 'アイランド'],
  ['wall', '壁付け I 型'],
  ['two', 'Ⅱ型（壁にコンロ・対面にシンク）'],
  ['l', 'L 型（壁にシンク・袖にコンロ）'],
];

/** ソファ・カップボードの形 */
export const SOFA_SHAPES: readonly (readonly ['i' | 'l', string])[] = [
  ['i', 'I 型（一直線）'],
  ['l', 'L 型（片側にカウチ／袖）'],
];
export const LEG_SIDES: readonly (readonly ['left' | 'right', string])[] = [
  ['right', '右'],
  ['left', '左'],
];
export const WASH_STYLES: readonly (readonly ['unit' | 'custom', string])[] = [
  ['unit', 'ユニット（既製品）'],
  ['custom', '造作（カウンター＋ボウル＋オープン棚）'],
];

/** 造作家具の形（名前・既定の幅 m・奥行 m・説明） */
export const BUILTIN_VARIANTS: Record<BuiltinVariant, { label: string; w: number; d: number; note: string }> = {
  wallShelf: { label: '造作本棚（壁一面・天井まで）', w: 2.4, d: 0.35, note: '縦板 600 前後の割り、棚板 350 ピッチ。本と小物を飾る' },
  shelfDesk: { label: '本棚＋デスク（スタディコーナー）', w: 2.0, d: 0.55, note: '天板 H720 の通しカウンター、上部はオープン棚' },
  floatTv: { label: 'フロートテレビボード＋飾り棚', w: 2.4, d: 0.42, note: '床から浮かせた箱（H250〜600）と上部の浮き棚' },
  openShelf: { label: '飾り棚（浮き棚 3 段）', w: 1.6, d: 0.25, note: '壁から持ち出した厚板の棚' },
  bench: { label: '造作ベンチ（収納付き）', w: 1.8, d: 0.45, note: '窓辺・ダイニング脇。座面 H420、クッション付き' },
  counter: { label: 'スタディカウンター（壁付け）', w: 2.0, d: 0.5, note: '天板 H720 の持ち出しカウンター' },
  tallStorage: { label: '壁面収納（扉付き・天井まで）', w: 2.4, d: 0.45, note: 'クロスになじむフラット扉、目地だけ見せる' },
  lowShelf: { label: '腰高のオープン棚', w: 1.8, d: 0.35, note: '窓下・吹抜の手すり際。H900' },
  shelves: { label: '可動棚（収納の中）', w: 1.8, d: 0.4, note: '側板と棚板 5 段。扉なし' },
};

/** 平面に描くときの外形 (m): 幅 w（並び方向）、奥行 d、基準点から奥行方向への始まり v0 */
export function furnitureDims(it: FurnitureItem): { w: number; d: number; v0: number } {
  switch (it.kind) {
    case 'kitchen':
      if (it.kitchenType === 'l') return { w: Math.max(1.8, (it.len ?? 3) - 0.3), d: it.d ? Math.max(1.5, Math.min(2.8, it.d)) : 2.1, v0: 0 };
      {
        const dw = drawnWallWidth(it);
        if (dw) return { w: dw, d: 0.7, v0: 0 };
        const tw = twoDrawn(it);
        if (tw) return { w: 2 * Math.max(Math.abs(tw.backOff) + tw.backLen / 2, tw.islandLen / 2), d: (it.d ? Math.max(1.2, Math.min(2.6, it.d)) : 1.52) + 0.45, v0: 0 };
      }
      return { w: Math.max(1.5, (it.len ?? 3) - 0.3), d: (it.kitchenType ?? 'peninsula') === 'wall' ? 0.7 : (it.d ? Math.max(1.2, Math.min(2.6, it.d)) : 1.52) + 0.45, v0: 0 };
    case 'builtin': {
      // 寸法で作る造作（ニッチは壁の中へ。足元の外形は、選べるように壁の面の手前まで）
      if (it.joinery) return it.joinery.kind === 'niche' ? { w: it.joinery.w * MM, d: it.joinery.d * MM + 0.05, v0: -it.joinery.d * MM } : { w: it.joinery.w * MM, d: it.joinery.d * MM, v0: 0 };
      const b = BUILTIN_VARIANTS[it.variant ?? 'wallShelf'];
      return { w: it.w ?? b.w, d: it.d ?? b.d, v0: 0 };
    }
    case 'fridge':
      return { w: 0.68, d: 0.7, v0: 0 };
    case 'cupboard':
      return { w: it.w ?? 1.8, d: it.shape === 'l' ? Math.max(0.9, it.leg ?? 1.8) : 0.45, v0: 0 };
    case 'hanger':
      return { w: it.w ?? 1.8, d: it.d && /^sh\d/.test(it.id) ? it.d : 0.6, v0: 0 };
    case 'dining':
      return { w: it.w ?? 1.8, d: 1.65, v0: -0.83 };
    case 'sofa':
      return { w: it.w ?? 2.1, d: it.shape === 'l' ? Math.max(1.2, it.leg ?? 1.6) : 0.9, v0: 0 };
    case 'coffeeTable':
      if (it.w && it.d && !it.round && !off('RECT_COFFEE_TABLE')) return { w: Math.max(0.5, Math.min(1.6, it.w)), d: Math.max(0.4, Math.min(1.0, it.d)), v0: 0.3 - Math.max(0.4, Math.min(1.0, it.d)) / 2 };
      return { w: 1.0, d: 0.5, v0: 0 };
    case 'tv':
      return { w: it.w ?? 1.8, d: 0.42, v0: 0 };
    case 'rug':
      return { w: it.w ?? 2.2, d: it.d ?? 1.6, v0: 0 };
    case 'plant':
      return { w: 0.5 * (it.w ?? 1), d: 0.5 * (it.w ?? 1), v0: -0.25 * (it.w ?? 1) };
    case 'chair':
      return { w: 0.75, d: 0.8, v0: -0.4 };
    case 'bed':
      return { w: (it.w ?? 1.4) + 0.06, d: 2.04, v0: -0.04 };
    case 'nightstand':
      return { w: 0.45, d: 0.4, v0: 0 };
    case 'desk':
      return { w: Math.max(0.9, Math.min(2.4, it.w ?? 1.0)), d: 1.2, v0: 0 };
    case 'cabinet':
      return { w: 1.2, d: 0.45, v0: 0 };
    case 'bookshelf':
      return { w: 0.9, d: 0.32, v0: 0 };
    case 'lowTable':
      return { w: 1.2, d: 2.0, v0: -1.0 };
    case 'bath':
      return { w: it.len ?? 1.6, d: 0.8, v0: 0 };
    case 'mirror':
      return { w: 0.45, d: 0.06, v0: 0 };
    case 'washstand':
      return { w: it.w ?? 0.77, d: it.washStyle === 'custom' ? 0.55 : 0.52, v0: 0 };
    case 'washer':
      return { w: 0.6, d: 0.6, v0: 0 };
    case 'toilet':
      return { w: 0.4, d: 0.75, v0: 0 };
    case 'shoeCabinet':
      return { w: 1.22, d: 0.4, v0: 0 };
  }
}

/**
 * 置き方の確かめ（core/furnitureFit.ts）に使う外形。対面のキッチン（アイランド・ペニンシュラ・Ⅱ型）は、
 * 壁側の列（奥行 0.65）と、カウンターまでの通路＋カウンター（カウンターの幅だけ）の 2 つ。
 * 1 つの長方形で包むと、カウンターの端につないだ食卓が「キッチンに重なる」と見なされる
 */
export function furnitureFootprint(it: FurnitureItem): ReturnType<typeof furnitureDims> & { parts?: { u0: number; u1: number; v0: number; v1: number }[] } {
  const dm = furnitureDims(it);
  if (it.kind !== 'kitchen') return dm;
  const c = counterOf(it);
  if (!c) return dm;
  const tw = twoDrawn(it);
  if (tw) return { ...dm, parts: [{ u0: tw.backOff - tw.backLen / 2, u1: tw.backOff + tw.backLen / 2, v0: 0, v1: 0.65 }, { u0: c.u0, u1: c.u1, v0: 0, v1: c.v1 }] };
  return { ...dm, parts: [{ u0: -dm.w / 2, u1: dm.w / 2, v0: 0, v1: 0.65 }, { u0: c.u0, u1: c.u1, v0: 0, v1: c.v1 }] };
}

function sideFrame(ctx: RoomCtx, s: Side, R = ctx.R): { f: Frame; len: number } {
  const { mb, y } = ctx;
  const cx = (R.minX + R.maxX) / 2;
  const cz = (R.minZ + R.maxZ) / 2;
  switch (s) {
    case 'n':
      return { f: new Frame(mb, V(cx, y, R.minZ), V(1, 0, 0), V(0, 0, 1)), len: R.maxX - R.minX };
    case 's':
      return { f: new Frame(mb, V(cx, y, R.maxZ), V(-1, 0, 0), V(0, 0, -1)), len: R.maxX - R.minX };
    case 'w':
      return { f: new Frame(mb, V(R.minX, y, cz), V(0, 0, -1), V(1, 0, 0)), len: R.maxZ - R.minZ };
    case 'e':
      return { f: new Frame(mb, V(R.maxX, y, cz), V(0, 0, 1), V(-1, 0, 0)), len: R.maxZ - R.minZ };
  }
}

const opposite: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };

/** 壁沿いの区間 [u0,u1]（中心基準）が開口と干渉しないか */
function isFree(ctx: RoomCtx, s: Side, u0: number, u1: number): boolean {
  return !ctx.blocked[s].some(([a, b]) => a < u1 && b > u0);
}

/** 幅 w の家具を置ける、中央に最も近い位置 */
function findSpot(ctx: RoomCtx, s: Side, w: number, len: number, prefer = 0): number | null {
  const cands: number[] = [];
  for (let u = -len / 2 + w / 2 + 0.05; u <= len / 2 - w / 2 - 0.05; u += 0.05) cands.push(u);
  cands.sort((a, b) => Math.abs(a - prefer) - Math.abs(b - prefer));
  // 壁のある所を先に探す（L 字の部屋で、壁の無い所に本棚が浮いていた。事例14 1 階の趣味部屋）
  const open = ctx.open?.[s];
  if (open?.length) {
    const backed = (u0: number, u1: number) => !open.some(([a, b]) => a < u1 - 0.05 && b > u0 + 0.05);
    for (const u of cands) if (isFree(ctx, s, u - w / 2, u + w / 2) && backed(u - w / 2, u + w / 2)) return u;
  }
  // 壁のある所に入らなければ、今までどおり（壁が読めていない部屋で、家具が消えないように）
  for (const u of cands) if (isFree(ctx, s, u - w / 2, u + w / 2)) return u;
  return null;
}

/** 辺を順に見て、幅 w の物の背が全部壁に付く所（戸・窓の前は避ける）。無ければ null（findSpot と違い、壁の無い所には置かない） */
function backedSpot(ctx: RoomCtx, order: Side[], w: number): { f: Frame; u: number; len: number } | null {
  for (const s of order) {
    const { f, len } = sideFrame(ctx, s);
    const u = findSpot(ctx, s, w, len, 0);
    if (u == null || ctx.open?.[s]?.some(([a, b]) => a < u + w / 2 - 0.05 && b > u - w / 2 + 0.05)) continue;
    return { f, u, len };
  }
  return null;
}

/** 実物モデルを使える環境か（ブラウザ）。使えない場合は簡易形状で植物を描く */
let modelsAvailable = typeof document !== 'undefined';
export function setModelsAvailable(v: boolean) {
  modelsAvailable = v;
}

export function buildFurniture(
  model: BuildingModel,
  opts: {
    cut?: { level: number; y: number };
    clip?: ClipPlane;
    /** 輪切りのとき: 家全体で決めた「大きい鉢を置く部屋」（前に全体を作ったときの potRoom）。省略時は、ここで家全体を 1 度作って決める */
    potRoom?: string | null;
    /** 置き場所だけを決める（形は作らない。返る mb は空） */
    itemsOnly?: boolean;
  } = {},
): {
  mb: MeshBuilder;
  lights: LightPoint[];
  occupancy: Map<string, Footprint[]>;
  kitchenSide: Map<string, Side>;
  models: ModelPlacement[];
  items: Map<number, FurnitureItem[]>;
  /** 部屋ごとの小物の数（点検・テスト用。1 室 3 点まで） */
  props: Map<string, number>;
  /** 自動で大きい鉢を置いた部屋（1 邸に 1 つ。置かなければ null） */
  potRoom: string | null;
} {
  model = withStepBlocks(model);
  // 中庭の真上の「部屋ではない区画」には家具を置かない（建物と同じ形に直してから置く。core/courtyard.ts）
  model = openCourtyards(model);
  // 輪切り（上の階を作らない）でも、鉢を置く部屋は家全体で決めたものに合わせる
  // （2 階 LDK の家の 1 階を切ると、LDK に置くはずの鉢が玄関に出てしまう）
  const potPlan = opts.cut ? (opts.potRoom !== undefined ? opts.potRoom : buildFurniture(model).potRoom) : undefined;
  const mb = opts.itemsOnly && !(globalThis as { __NO_ITEMS_ONLY?: boolean }).__NO_ITEMS_ONLY ? new NoMesh() : new MeshBuilder();
  // 輪切り（模型）: 切断面より上は作らず、切った階より上の階の家具は置かない
  mb.clip = opts.clip ?? (opts.cut ? topClip(opts.cut.y) : null);
  // 断面（鉛直に切る）: 切った家具の切り口は、その家具の素材で閉じる。白い切り口（cut.face）は壁・床の切り口の色なので、
  // 切った収納・冷蔵庫・カウンターが白い板になると壁に見える（__NO_SECTION_FURN_CAP で以前の白い切り口）
  mb.capSelf = !!mb.clip && Math.abs(mb.clip.n.y) < 0.5 && !(globalThis as { __NO_SECTION_FURN_CAP?: boolean }).__NO_SECTION_FURN_CAP;
  // 自動配置の家具の id は作るたびに同じ（fi1, fi2 …）にする。連番を戻さないと、3D で選んだ家具が次の描画で見つからない
  itemSeq = 0;
  currentModels = [];
  currentProps = new Map();
  pendingEntrancePot = null;
  // 図面に植物の記号がある家は、その記号だけを置く（自動の鉢は足さない）
  potLocked = model.floors.some((f) => !model.furniture?.some((o) => o.level === f.level) && (f.planItems ?? []).some((it) => it.kind === 'plant'));
  housePot = null;
  potOnly = potPlan;
  const lights: LightPoint[] = [];
  const occupancy = new Map<string, Footprint[]>();
  kitchenSides = new Map();
  const items = new Map<number, FurnitureItem[]>();
  for (const f of model.floors) {
    if (opts.cut && f.level > opts.cut.level) continue;
    currentItems = [];
    items.set(f.level, currentItems);
    // 手で置き直した階は、その家具だけを置く（天井の照明は自動のまま）
    const override = model.furniture?.find((o) => o.level === f.level);
    floorBeds = (override?.items ?? f.planItems ?? []).filter((x) => x.kind === 'bed');
    const env: ItemEnv = { mb, y: f.elevation * MM, ceilingY: f.ceilingHeight * MM, lights, walls: f.walls, floor: f, openings: f.openings, floorAbove: floorAboveOf(model, f), hangY: hangYOf(model, f) };
    // 洗面台・洗濯機は、図面に描いてあればその分だけ。無ければ階に 1 組（洗面室・ランドリー・脱衣室のどれか 1 室ずつ）
    const wash = washRoomsOf(f, model);
    for (const room of f.rooms) {
      let inner = largestInnerRect(room.polygon, 5);
      if (!inner) continue;
      // 階段の上には家具を置かない: 部屋の内側の矩形から階段を除いた最大の矩形を使う
      const stairRects = f.stairs.filter((st) => st.maxX > inner!.minX && st.minX < inner!.maxX && st.maxY > inner!.minY && st.minY < inner!.maxY).map((st) => ({ minX: st.minX - 150, minY: st.minY - 150, maxX: st.maxX + 150, maxY: st.maxY + 150 }));
      if (stairRects.length) {
        const parts = rectsMinus([inner], stairRects).sort((a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY));
        if (parts[0]) inner = parts[0];
      }
      const inset = 0.07;
      const R = {
        minX: inner.minX * MM + inset,
        maxX: inner.maxX * MM - inset,
        minZ: inner.minY * MM + inset,
        maxZ: inner.maxY * MM - inset,
      };
      if (R.maxX - R.minX < 0.5 || R.maxZ - R.minZ < 0.5) continue;
      currentOcc = [];
      occupancy.set(room.id, currentOcc);
      currentRoomId = room.id;
      // 玄関・土間収納の土間は FL − 180（下駄箱などはその床の上に）
      // 床の段差（玄関の土間 −180・小上がり +400・ダウンリビング −400）の上に置く。天井までの高さはその分変わる
      const offMm = roomFloorOffsetMm(room);
      const roomEnv: ItemEnv = { ...env, y: env.y + offMm * MM, room };
      const ctx: RoomCtx = { mb, R, y: roomEnv.y, blocked: { n: [], s: [], e: [], w: [] }, windows: { n: 0, s: 0, e: 0, w: 0 }, lights, room, env: roomEnv, has: new Set(), wash };
      collectBlocked(ctx, f, inner);
      const ceilingY = Math.max(1.8, ((room.ceilingHeight ?? f.ceilingHeight) - offMm) * MM);
      const center = V((R.minX + R.maxX) / 2, ctx.y + ceilingY - 0.02, (R.minZ + R.maxZ) / 2);
      // ホームエレベーター: 一番下の階に、かご（白い壁・手すり・操作盤・ステンレスの戸）。上の階は昇降路（暗い穴と案内のレール、乗り場の戸）。
      // 以前は「2.0 帖のフローリングの空室に引戸」で、エレベーターに見えなかった（第 4 部 種類 27）。家具ではないので、手で置き直した階にも出す
      if (isElevatorRoom(room) && !off('EV_CAR')) {
        layoutElevator(ctx, model, f);
        lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
        continue;
      }
      if (override) {
        if (!excludedFromFloorArea(room.type) && (!['other', 'closet', 'storage'].includes(room.type) || (room.type === 'other' && isSpecialRoomName(room.name) && !isShaftName(room.name)))) lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
        continue;
      }
      // 図面の記号から読んだ家具は、図面どおりの位置・向きに先に置く
      // 図面の植物の記号は、ほかの家具を置き終えてから置く（天板・収納の上にある記号は、その上の枝ものにするため）
      const planPlants: FurnitureItem[] = [];
      const livingSide = room.type === 'living' && /リビング側/.test(room.name) && f.rooms.some((r) => r !== room && r.type === 'ldk');
      // 設備・大きい物から先に置く（あとの物が、先に置いた物と重ならないように確かめる）
      const planHere = (f.planItems ?? []).filter((it) => it.roomId === room.id).sort((a, b) => planOrder(a.kind) - planOrder(b.kind));
      for (const src of planHere) {
        const it = { ...src };
        // LDK のリビング側の区画（食卓はキッチン側）に「食卓」と読めた卓は、ソファの前のローテーブル。
        // 食卓のまま置くと、椅子 4 脚がリビングの真ん中に出て、ソファを置く所が無くなる（第 4 部 種類 10）
        if (it.kind === 'dining' && livingSide && !off('LIVING_SIDE_TABLE')) {
          const r = it.rot / DEG;
          it.kind = 'coffeeTable';
          it.x = Math.round(it.x + Math.sin(r) * 250);
          it.y = Math.round(it.y - Math.cos(r) * 250);
          delete it.w;
        }
        if (it.kind === 'plant') {
          planPlants.push(it);
          ctx.has.add(it.kind);
          continue;
        }
        // 図面の記号の位置が、部屋の外（外壁の芯・隣の部屋）や先に置いた家具の上にあれば、50cm までずらして収める。
        // 収まらない食卓・ソファ・小物は、記号の読み違いとして置かず、自動の配置に任せる（第 4 部 種類 10。戸の前は図面どおり）
        // 設備・造作・ベッドは 30cm まで（壁の芯の上に読めた物を、壁の面まで戻す程度）。収まらなければ図面の位置のまま。
        // 壁掛けのテレビは図面の壁の線から読んでいるので動かさない（階段の横の壁など、部屋の外形の外にあることがある）
        if (it.kind !== 'tv') {
          const drop = PLAN_DROP_KINDS.has(it.kind);
          const x0 = it.x, y0 = it.y;
          const fits = fitNear(it, roomEnv, { along: [1, 0], inward: [0, 1], max: drop ? 0.5 : 0.3, doors: false, free: true });
          if (!fits && drop) continue;
          if (!fits) {
            it.x = x0;
            it.y = y0;
          }
        }
        emitItem(it, roomEnv);
        ctx.has.add(it.kind);
        if (it.kind === 'kitchen') ctx.planKitchen = it;
        if (it.kind === 'sofa') (ctx.planSofas ??= []).push(it);
      }
      switch (room.type) {
        case 'ldk':
        case 'living':
        case 'dining':
        case 'kitchen':
          layoutLDK(ctx, model, f);
          break;
        case 'bedroom':
        case 'kids':
          layoutBedroom(ctx, room.name.includes('主') || (R.maxX - R.minX) * (R.maxZ - R.minZ) > 11);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'study':
          layoutStudy(ctx);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'japanese':
          layoutJapanese(ctx);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'bath':
          layoutBath(ctx);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'washroom':
          layoutWash(ctx);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'toilet':
          layoutToilet(ctx);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'entrance':
          layoutEntrance(ctx, f);
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'hall':
          lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        case 'closet':
          layoutCloset(ctx);
          break;
        case 'other':
          // ペット室・ジム・音楽室など（用途は分かるが決まった家具は無い部屋）: 照明だけ
          if (isSpecialRoomName(room.name) && !isShaftName(room.name)) lights.push({ pos: center, kind: 'ceiling', roomId: room.id });
          break;
        default:
          break;
      }
      // 図面の植物の記号も、1 室の小物の上限（3 点）まで
      for (const it of planPlants) if (propCount() < PROP_MAX) emitItem({ ...it }, roomEnv);
    }
    for (const o of f.outlets ?? []) {
      const r = o.rot / DEG;
      const room = f.rooms.find((q) => pointInPolygon({ x: o.x - Math.sin(r) * 150, y: o.y + Math.cos(r) * 150 }, q.polygon));
      drawOutlet(mb, { origin: V(o.x * MM, env.y + roomFloorOffsetMm(room) * MM, o.y * MM), along: V(Math.cos(r), 0, Math.sin(r)), inward: V(-Math.sin(r), 0, Math.cos(r)) }, o.h, o.kind);
    }
    if (override) {
      for (const it of override.items) {
        const room = (it.roomId && f.rooms.find((r) => r.id === it.roomId)) || f.rooms.find((r) => pointInPolygon({ x: it.x, y: it.y }, r.polygon));
        currentRoomId = room?.id ?? '';
        if (currentRoomId && !occupancy.has(currentRoomId)) occupancy.set(currentRoomId, []);
        currentOcc = currentRoomId ? occupancy.get(currentRoomId)! : null;
        emitItem({ ...it, roomId: currentRoomId || undefined }, { ...env, walls: undefined, y: env.y + roomFloorOffsetMm(room) * MM });
      }
    }
  }
  // 大きい鉢を LDK に置かなかった家は、玄関の下足入れの脇に 1 つ
  const pend = pendingEntrancePot as { roomId: string; run: () => void } | null;
  if (pend && !housePot && !potLocked && (potOnly === undefined || potOnly === pend.roomId)) pend.run();
  pendingEntrancePot = null;
  currentOcc = null;
  currentItems = null;
  // 切断で取り除いた側・切断面より上の実物モデル（観葉植物など）は置かない
  const clip = mb.clip;
  const models = clip ? currentModels.filter((m) => m.pos.dot(clip.n) - clip.d < (clip.n.y > 0.5 ? -0.3 : 0)) : currentModels;
  return { mb, lights, occupancy, kitchenSide: kitchenSides, models, items, props: currentProps, potRoom: housePot };
}

/**
 * アクセントの壁の手掛かり（building の BuildOptions.accentHints）: テレビを置いた位置（mm）。
 * LDK・居間のアクセントは 1 室 1 面で、テレビの壁を先に選ぶ
 */
export function accentHintsOf(items: Map<number, FurnitureItem[]>): { level: number; x: number; y: number }[] {
  const out: { level: number; x: number; y: number }[] = [];
  for (const [level, its] of items) for (const it of its) if (it.kind === 'tv' || (it.kind === 'builtin' && it.variant === 'floatTv')) out.push({ level, x: it.x, y: it.y });
  return out;
}

/**
 * 置いた家具の崩れ（部屋の外・重なり・戸の前。core/furnitureFit.ts）を数える。点検・テスト用。
 * 家具を置くのと同じ形（中庭の真上の区画を外へ開いた形）の階で確かめる
 */
export function furnitureCheck(model: BuildingModel): FurnitureFault[] {
  const m = openCourtyards(model);
  return furnitureFaults(m.floors, buildFurniture(model).items, furnitureFootprint);
}

/** 置く家具の一覧（手で置き直した階はその内容、ほかは自動配置の結果） */
export function furnitureItems(model: BuildingModel): Map<number, FurnitureItem[]> {
  // 形づくりが時間のほとんど（大きい家で 8 割）なので、置き場所だけのときは作らない。__NO_ITEMS_ONLY で切る
  return buildFurniture(model, { itemsOnly: true }).items;
}

function sideOfRot(rot: number): Side {
  const r = ((Math.round(rot / 90) % 4) + 4) % 4;
  return (['n', 'e', 's', 'w'] as Side[])[r];
}

/**
 * 置き直しても収まらないとき、それでも置く物（無いと部屋が成り立たない設備）。ほかの自動の家具は、
 * 部屋の外へ出る・ほかの家具と重なる・戸の前をふさぐなら置かない（第 4 部 種類 10）
 */
const KEEP_KINDS = new Set<FurnitureKind>(['kitchen', 'bath', 'toilet', 'bed']);
/** 壁から離して置く家具（壁沿いだけでなく、部屋の奥・手前へもずらしてよい） */
const FREE_KINDS = new Set<FurnitureKind>(['dining', 'lowTable', 'coffeeTable']);

/** 図面の記号から置く家具か（自動で置く家具の id は fi…、確かめ用は ?） */
const isPlanId = (id: string) => !id.startsWith('fi') && id !== '?';

/** その位置に置いたときの崩れ（部屋の外・家具どうしの重なり・戸の前）。確かめられないとき（手修正の階など）は null */
function faultsAt(it: FurnitureItem, env: ItemEnv, o: { doors?: boolean } = {}) {
  if (!env.floor || !currentItems || off('FURN_FIT')) return null;
  return itemFaults(it, env.floor, currentItems, furnitureFootprint, { room: env.room, doors: o.doors, stairs: !isPlanId(it.id) });
}

/**
 * 収まる位置を探す: 元の位置から壁沿い（along）に ±max、壁から離せる家具は奥行き（inward）にも ±max、5cm 刻みで近い順に。
 * 見つかれば x・y を書き換えて true。見つからなければ、崩れの一番小さい位置に寄せて false
 */
function fitNear(it: FurnitureItem, env: ItemEnv, o: { along: [number, number]; inward: [number, number]; max: number; doors?: boolean; free?: boolean }): boolean {
  const first = faultsAt(it, env, o);
  if (!first || faultsOk(first, o)) return true;
  const score = (r: NonNullable<typeof first>) => r.out / 1000 + r.overlap + (o.doors === false ? 0 : r.door);
  const x0 = it.x, y0 = it.y;
  const step = o.max > 0.6 ? 100 : 50;
  const n = Math.round((o.max * 1000) / step);
  const free = o.free || FREE_KINDS.has(it.kind);
  const cands: [number, number][] = [];
  for (let i = -n; i <= n; i++) for (let j = free ? -n : 0; j <= (free ? n : Math.min(n, 2)); j++) if (i || j) cands.push([i * step, j * step]);
  cands.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
  let best = { s: score(first), x: x0, y: y0 };
  for (const [du, dv] of cands) {
    it.x = Math.round(x0 + o.along[0] * du + o.inward[0] * dv);
    it.y = Math.round(y0 + o.along[1] * du + o.inward[1] * dv);
    const r = faultsAt(it, env, o)!;
    if (faultsOk(r, o)) return true;
    const sc = score(r);
    if (sc < best.s - 1e-6) best = { s: sc, x: it.x, y: it.y };
  }
  it.x = best.x;
  it.y = best.y;
  return false;
}

/**
 * 家具を置く: 位置・向きを記録してから形を作る（手修正の初期値・平面図・3D を同じ経路で）。
 * 置く前に、部屋の外へ出ない・ほかの家具と重ならない・戸の前をふさがないかを確かめ、だめなら近くへずらす。
 * それでも収まらない物は置かない（KEEP_KINDS の設備だけは、いちばんましな位置に置く）。置いたら true
 */
function place(kind: FurnitureKind, fr: Frame, u: number, v: number, env: ItemEnv, extra: Partial<FurnitureItem> = {}): boolean {
  const p = fr.point(u, v, 0);
  const it: FurnitureItem = { id: `fi${itemSeq + 1}`, kind, x: Math.round(p.x / MM), y: Math.round(p.z / MM), rot: Math.round(Math.atan2(fr.along.z, fr.along.x) * DEG), roomId: currentRoomId || undefined, ...extra };
  if (!FIT_SKIP.has(kind)) {
    // 壁から離して置く家具（食卓・座卓）は、部屋の中を広めに探す（食卓は 3m まで: L 字の LDK の、キッチンから離れた空き）
    const ok = fitNear(it, env, { along: [fr.along.x, fr.along.z], inward: [fr.inward.x, fr.inward.z], max: kind === 'dining' ? 3.0 : FREE_KINDS.has(kind) ? 1.5 : 0.6 });
    if (!ok && !KEEP_KINDS.has(kind)) return false;
  }
  itemSeq++;
  const s0 = snapOf(env);
  emitItem(it, env);
  // 壁から押し戻したあとで戸の前・ほかの家具に掛かったら、取り消す（押し戻しは壁しか見ない）
  const done = currentItems?.slice(s0.items).find((x) => x.id === it.id);
  if (!FIT_SKIP.has(kind) && !KEEP_KINDS.has(kind) && done) {
    const r = faultsAt(done, env);
    if (r && !faultsOk(r)) {
      restoreTo(env, s0);
      itemSeq--;
      return false;
    }
  }
  return true;
}

/** 壁沿いに ±max ずらして収まる位置（u）。収まらなければ null */
function fitAlong(kind: FurnitureKind, fr: Frame, u: number, v: number, env: ItemEnv, extra: Partial<FurnitureItem> = {}, o: { doors?: boolean } = {}, max = 0.6): number | null {
  for (let k = 0; k <= Math.round(max / 0.05); k++)
    for (const sg of k ? [1, -1] : [1]) {
      const uu = u + sg * k * 0.05;
      if (fitsAt(kind, fr, uu, v, env, extra, o)) return uu;
    }
  return null;
}

/** 図面の記号から置く順（設備・大きい物から） */
const PLAN_ORDER: FurnitureKind[] = ['kitchen', 'bath', 'toilet', 'washstand', 'washer', 'builtin', 'cupboard', 'fridge', 'bed', 'sofa', 'dining', 'desk'];
const planOrder = (k: FurnitureKind) => {
  const i = PLAN_ORDER.indexOf(k);
  return i < 0 ? PLAN_ORDER.length : i;
};
/** 図面の記号の位置に収まらなければ置かない物（自動の配置が代わりに置く） */
const PLAN_DROP_KINDS = new Set<FurnitureKind>(['dining', 'sofa', 'coffeeTable', 'chair', 'nightstand', 'cabinet', 'bookshelf', 'lowTable', 'desk']);

/** 階ごとの洗面台・洗濯機を置く部屋（自動）。図面に描いてあれば自動では足さない */
interface WashPlan {
  washstand: string | null;
  washer: string | null;
}
function washRoomsOf(f: Floor, model?: BuildingModel): WashPlan {
  const rooms = f.rooms.filter((r) => r.type === 'washroom');
  if (off('WASH_DEDUP')) return { washstand: '*', washer: '*' };
  const planned = (k: FurnitureKind) => (f.planItems ?? []).some((it) => it.kind === k && f.rooms.find((r) => r.id === it.roomId)?.type !== 'toilet');
  const pick = (pats: RegExp[]) => {
    for (const re of pats) {
      const r = rooms.find((x) => re.test(x.name.normalize('NFKC')));
      if (r) return r.id;
    }
    return rooms[0]?.id ?? null;
  };
  return {
    washstand: planned('washstand') ? null : pick([/洗面/, /脱衣/, /ランドリー|家事/]),
    washer: planned('washer') || (model && !off('WASHER_ONE_HOUSE') && washerLevel(model) !== f.level) ? null : pick([/ランドリー|家事/, /脱衣/, /洗面/]),
  };
}

/**
 * 自動で洗濯機を足してよい階（1 邸に 1 か所）。どこかの階の図面に洗濯機が描いてあれば、どの階にも足さない（null）。
 * 以前は階ごとに見ていて、2 階に洗濯機の描いてある家の 3 階の洗面にも足し、図面に無い洗濯機が洗面のカウンターの前をふさいでいた
 */
function washerLevel(model: BuildingModel): number | null {
  if (model.floors.some((f) => (f.planItems ?? []).some((it) => it.kind === 'washer'))) return null;
  const rank = (f: Floor) => {
    const names = f.rooms.filter((r) => r.type === 'washroom').map((r) => r.name.normalize('NFKC'));
    return !names.length ? 9 : names.some((n) => /ランドリー|家事/.test(n)) ? 0 : names.some((n) => /脱衣/.test(n)) ? 1 : 2;
  };
  const best = model.floors.slice().sort((a, b) => rank(a) - rank(b) || a.level - b.level)[0];
  return best && rank(best) < 9 ? best.level : null;
}

/** その位置に置けるか（置かずに確かめるだけ） */
function fitsAt(kind: FurnitureKind, fr: Frame, u: number, v: number, env: ItemEnv, extra: Partial<FurnitureItem> = {}, o: { doors?: boolean } = {}): boolean {
  const p = fr.point(u, v, 0);
  const r = faultsAt({ id: '?', kind, x: Math.round(p.x / MM), y: Math.round(p.z / MM), rot: Math.round(Math.atan2(fr.along.z, fr.along.x) * DEG), roomId: currentRoomId || undefined, ...extra }, env, o);
  return !r || faultsOk(r, o);
}

/** 大きい鉢（丸い鉢の細い株立ちの木）を置く。1 邸に 1 つ・1 室の小物 3 点まで。置けたらその部屋を覚える */
function placePot(fr: Frame, u: number, v: number, env: ItemEnv, scale: number) {
  if (!mayPot()) return;
  const before = propCount();
  place('plant', fr, u, v, env, { w: scale });
  if (propCount() > before) housePot = currentRoomId;
}

/**
 * 足した占有範囲が壁の面からどれだけ中へ入り込んでいるか（m）と、押し戻す向き。
 * 壁の芯を 5cm おきにたどり、家具の外形（AABB）を壁厚の半分だけ広げた中に入る点の深さを見る
 */
function wallIntrusion(fps: Footprint[], walls: Wall[]): { pen: number; push: THREE.Vector2 } {
  let pen = 0;
  const push = new THREE.Vector2();
  for (const fp of fps) {
    for (const w of walls) {
      const ax = w.a.x * MM, az = w.a.y * MM, bx = w.b.x * MM, bz = w.b.y * MM;
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 0.05) continue;
      const t = (w.thickness || 120) * MM * 0.5;
      if (Math.max(ax, bx) < fp.minX - t || Math.min(ax, bx) > fp.maxX + t || Math.max(az, bz) < fp.minZ - t || Math.min(az, bz) > fp.maxZ + t) continue;
      const n = Math.max(2, Math.ceil(L / 0.05));
      let wp = 0;
      for (let i = 0; i <= n; i++) {
        const x = ax + ((bx - ax) * i) / n;
        const z = az + ((bz - az) * i) / n;
        const dx = Math.min(x - fp.minX, fp.maxX - x);
        const dz = Math.min(z - fp.minZ, fp.maxZ - z);
        if (dx > -t && dz > -t) wp = Math.max(wp, Math.min(dx, dz) + t);
      }
      if (wp > pen) {
        pen = wp;
        // 壁の法線のうち、家具の中心の側
        const nx = -(bz - az) / L, nz = (bx - ax) / L;
        const cx = (fp.minX + fp.maxX) / 2 - ax, cz = (fp.minZ + fp.maxZ) / 2 - az;
        const sgn = nx * cx + nz * cz >= 0 ? 1 : -1;
        push.set(nx * sgn, nz * sgn);
      }
    }
  }
  return { pen, push };
}

/** これ以上壁に入り込んだら置き直す（m）。薄い巾木・額縁ぶんの誤差は見逃す */
const WALL_TOL = 0.03;
/** 置き直しても入り込むとき、無くても困らない物は置かない */
const OPTIONAL_KINDS = new Set<FurnitureKind>(['fridge', 'plant', 'chair', 'nightstand', 'desk', 'bookshelf', 'cabinet', 'cupboard', 'tv', 'coffeeTable', 'rug', 'lowTable', 'builtin']);

/** 置いた物の記録の印（置き直し・取り消しに使う） */
type Snap = { mb: ReturnType<MeshBuilder['mark']>; occ: number; items: number; lights: number; models: number; plan: number; props: number };
function snapOf(env: ItemEnv): Snap {
  return { mb: env.mb.mark(), occ: currentOcc?.length ?? 0, items: currentItems?.length ?? 0, lights: env.lights.length, models: currentModels.length, plan: currentPlan?.length ?? 0, props: propCount() };
}
function restoreTo(env: ItemEnv, s: Snap) {
  env.mb.restore(s.mb);
  if (currentOcc) currentOcc.length = s.occ;
  if (currentItems) currentItems.length = s.items;
  env.lights.length = s.lights;
  currentModels.length = s.models;
  if (currentPlan) currentPlan.length = s.plan;
  currentProps.set(currentRoomId, s.props);
}

/**
 * 記録した家具 1 つの形を作る。自動で置いた家具が壁を突き抜けていたら（図面の読み違い・狭い部屋）、
 * 壁から離れる向きに押し戻して置き直し、それでも突き抜ける小物は置かない
 */
function emitItem(it: FurnitureItem, env: ItemEnv) {
  if (it.joinery || !env.walls?.length || !currentOcc) {
    emitItemRaw(it, env);
    return;
  }
  const snap = () => snapOf(env);
  const back = (s: Snap) => restoreTo(env, s);
  const s0 = snap();
  emitItemRaw(it, env);
  let res = wallIntrusion(currentOcc.slice(s0.occ), env.walls);
  if (res.pen <= WALL_TOL) return;
  if (it.kind === 'kitchen') {
    // キッチンは動かさず（カップボード・照明の位置がキッチンから決まる）、端の冷蔵庫・背面収納を詰めて収める
    const variants: Partial<FurnitureItem>[] = [{ fridge: 'none' }, { fridge: 'none', len: Math.max(2.4, (it.len ?? 3) - 0.6) }];
    let best: { pen: number; v: Partial<FurnitureItem> } = { pen: res.pen, v: {} };
    for (const v of variants) {
      back(s0);
      emitItemRaw({ ...it, ...v }, env);
      const r = wallIntrusion(currentOcc.slice(s0.occ), env.walls).pen;
      if (r < best.pen - 0.02) best = { pen: r, v };
      if (r <= WALL_TOL) break;
    }
    // それでも当たるときは、壁から 30cm までの範囲でキッチンごと押し戻す
    for (let k = 0, cur = { ...best.v }; k < 3 && best.pen > WALL_TOL; k++) {
      back(s0);
      emitItemRaw({ ...it, ...cur }, env);
      const r = wallIntrusion(currentOcc.slice(s0.occ), env.walls);
      if (r.pen < best.pen - 0.02) best = { pen: r.pen, v: { ...cur } };
      const nx = (cur.x ?? it.x) + Math.round((r.push.x * (r.pen + 0.01)) / MM);
      const ny = (cur.y ?? it.y) + Math.round((r.push.y * (r.pen + 0.01)) / MM);
      if (Math.hypot(nx - it.x, ny - it.y) > 300) break;
      cur = { ...cur, x: nx, y: ny };
    }
    back(s0);
    Object.assign(it, best.v);
    emitItemRaw(it, env);
    return;
  }
  // 幅はそのまま → 部屋より長いソファ・造作（図面の記号の読み違い）は幅を詰めて、それぞれ壁から押し戻す
  const w0 = it.w ?? (it.kind === 'dining' ? 1.8 : it.kind === 'sofa' ? 2.1 : undefined);
  const widths = w0 && w0 > 1 ? [it.w, ...[0.92, 0.84, 0.76, 0.68].map((k) => +(w0 * k).toFixed(2))] : [it.w];
  let best = { pen: res.pen, x: it.x, y: it.y, w: it.w };
  for (const w of widths) {
    let cur = { x: it.x, y: it.y, w };
    for (let k = 0; k < 4; k++) {
      if (k > 0 || w !== it.w) {
        back(s0);
        emitItemRaw({ ...it, ...cur }, env);
        res = wallIntrusion(currentOcc.slice(s0.occ), env.walls);
      }
      if (res.pen < best.pen - 0.005) best = { pen: res.pen, ...cur };
      if (res.pen <= WALL_TOL) {
        Object.assign(it, cur);
        return;
      }
      cur = { ...cur, x: Math.round(cur.x + (res.push.x * (res.pen + 0.01)) / MM), y: Math.round(cur.y + (res.push.y * (res.pen + 0.01)) / MM) };
    }
  }
  back(s0);
  if (best.pen > 0.12 && OPTIONAL_KINDS.has(it.kind)) return;
  Object.assign(it, best);
  emitItemRaw(it, env);
}

/** 家具ごとの素材（木の色味・張地の色）→ 材料キーの差し替え表。既定（テイストの色）なら null */
export function finishKeyMap(it: Pick<FurnitureItem, 'woodTone' | 'fabricColor'>): Record<string, string> | null {
  const m: Record<string, string> = {};
  if (it.woodTone && it.woodTone !== 'natural') m['f.wood'] = `f.wood@${it.woodTone}`;
  if (it.fabricColor && it.fabricColor !== 'preset') {
    m['f.fabric'] = `f.fabric@${it.fabricColor}`;
    m['f.fabric2'] = `f.fabric2@${it.fabricColor}`;
  }
  return Object.keys(m).length ? m : null;
}

/**
 * キッチンの背面の壁（家具の基準の線）に、カウンターの天端から上 600 の帯に掛かる窓・戸が無いか。
 * あればタイルを張らない（窓をタイルの面でふさがない）。開口が分からないとき（手で置いた家具の描き直しなど）は張らない
 */
function backWallClear(it: FurnitureItem, env: ItemEnv): boolean {
  if (!env.openings || !env.walls) return false;
  const r = it.rot / DEG;
  const ax = Math.cos(r);
  const ay = Math.sin(r);
  const half = ((it.len ?? 3) * 1000) / 2 + 200;
  for (const o of env.openings) {
    if (o.kind === 'window' && (o.sill >= 1500 || o.sill + o.height <= 850)) continue;
    const w = env.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    for (const t of [o.t0, (o.t0 + o.t1) / 2, o.t1]) {
      const px = w.a.x + ((w.b.x - w.a.x) / L) * t - it.x;
      const py = w.a.y + ((w.b.y - w.a.y) / L) * t - it.y;
      const u = px * ax + py * ay;
      const v = -px * ay + py * ax;
      if (Math.abs(u) < half && v > -450 && v < 300) return false;
    }
  }
  return true;
}

function emitItemRaw(it: FurnitureItem, env: ItemEnv) {
  // この家具の素材（木の色味・張地）を部品の材料キーに掛ける（Frame は元のキーで角丸などを判断する）
  const prev = env.mb.keyMap;
  env.mb.keyMap = finishKeyMap(it) ?? prev;
  try {
    emitItemBody(it, env);
  } finally {
    env.mb.keyMap = prev;
  }
}

function floorAboveOf(model: BuildingModel, f: Floor): (x: number, y: number) => boolean {
  const upper = model.floors[model.floors.indexOf(f) + 1];
  let holes: ReturnType<typeof stairVoidsFor> | null = null;
  return (x, y) => {
    if (!upper) return true;
    holes ??= stairVoidsFor(model, upper);
    if (holes.some((h) => x > h.minX && x < h.maxX && y > h.minY && y < h.maxY)) return false;
    return upper.rooms.some((r) => r.type !== 'void' && r.polygon.length >= 3 && pointInPolygon({ x, y }, r.polygon));
  };
}

/**
 * 吊る照明の付く天井の高さ。吹抜の下の食卓のペンダントが、床の無い所（この階の天井の高さ）で線が途切れて宙に浮いていたので、
 * 吹抜の上の天井まで線を延ばす。globalThis.__NO_VOID_PENDANT = true で元の動き
 */
function hangYOf(model: BuildingModel, f: Floor): (x: number, y: number) => number {
  return (x, y) => {
    let top = f.ceilingHeight;
    if (off('VOID_PENDANT')) return top * MM;
    for (const u of model.floors.slice(model.floors.indexOf(f) + 1)) {
      const r = u.rooms.find((q) => q.type === 'void' && q.polygon.length >= 3 && pointInPolygon({ x, y }, q.polygon));
      if (!r) break;
      top = u.elevation - f.elevation + (r.ceilingHeight ?? u.ceilingHeight);
    }
    return top * MM;
  };
}

/** 室内の木の、指定の高さに対する葉の先の高さ（indoorTree の形から実測した最大） */
const TREE_TOP = 1.16;

/**
 * 室内の木を、上の階の床に当てない: 以前は図面の指定の高さのまま四方へ枝を張り、階段の吹抜の脇の木が 2 階の廊下の床と手すりを突き抜けていた。
 *  - 幹の真上に床がある: 葉の先が天井の 10cm 下に収まる高さまで下げる
 *  - 幹の真上は吹抜・階段の穴: 高さはそのまま、床の側へ張り出す枝葉だけを穴の中へ寄せる（刈り込んだ形。階段の吹抜を上る木の見どころを残す）
 * globalThis.__NO_TREE_FIT = true で元の動き
 */
function treeRoom(it: FurnitureItem, env: ItemEnv): { h: number; under?: (x: number, z: number) => boolean } {
  const h = it.h!;
  if (off('TREE_FIT') || !env.floorAbove || h * TREE_TOP <= env.ceilingY - 0.1) return { h };
  const above = env.floorAbove;
  if (above(it.x, it.y)) return { h: Math.min(h, (env.ceilingY - 0.1) / TREE_TOP) };
  return { h, under: (x, z) => above(x / MM, z / MM) };
}

/**
 * 壁ぎわの造作の棚の奥行（m）: 手前が階段の段に少し（15cm まで）掛かるときは、段の手前で止める（棚板が踏板を貫いていた）。
 * globalThis.__NO_SHELF_STAIR_FIT = true で元の動き
 */
function fitDepthToStairs(it: FurnitureItem, env: ItemEnv, d: number): number {
  if (off('SHELF_STAIR_FIT')) return d;
  const r = it.rot / DEG;
  const v = { x: -Math.sin(r), y: Math.cos(r) };
  const half = (it.w ?? 1) * 500 - 20;
  let out = d;
  for (const st of env.floor?.stairs ?? []) {
    const inside = (u: number, t: number) => {
      const x = it.x + Math.cos(r) * u + v.x * t;
      const y = it.y + Math.sin(r) * u + v.y * t;
      return x > st.minX && x < st.maxX && y > st.minY && y < st.maxY;
    };
    const us = [-half, -half / 2, 0, half / 2, half];
    if (!us.some((u) => inside(u, d * 1000)) || us.some((u) => inside(u, d * 1000 - 150))) continue;
    let t = d * 1000;
    while (t > 100 && us.some((u) => inside(u, t))) t -= 5;
    out = Math.min(out, (t - 15) / 1000);
  }
  return out;
}

/** 寸法で作る造作: 板を描き、平面図・歩く当たり判定には外形の箱を 1 つ載せる */
function joineryFurniture(fr: Frame, spec: JoinerySpec) {
  drawJoinery(fr.mb, fr, spec);
  const b = joineryBounds(joineryParts(spec));
  if (spec.kind === 'niche') return;
  const [w, d] = [(b.u1 - b.u0) * MM, (b.v1 - b.v0) * MM];
  const c = fr.point(((b.u0 + b.u1) / 2) * MM, ((b.v0 + b.v1) / 2) * MM, 0);
  const key = spec.body === 'wood' || spec.top === 'wood' ? 'f.wood' : 'f.cabinet';
  if (currentPlan && b.y0 < 1200) currentPlan.push({ key, shape: 'box', cx: c.x, cz: c.z, w, d, ax: fr.along.x, az: fr.along.z, r: 0, top: b.y1 * MM, roomId: currentRoomId });
  if (!currentOcc || b.y1 <= 300) return;
  const ex = (Math.abs(fr.along.x) * w + Math.abs(fr.inward.x) * d) / 2;
  const ez = (Math.abs(fr.along.z) * w + Math.abs(fr.inward.z) * d) / 2;
  currentOcc.push({ minX: c.x - ex, maxX: c.x + ex, minZ: c.z - ez, maxZ: c.z + ez, maxY: b.y1 * MM, baseY: fr.origin.y + b.y0 * MM, key });
}

function emitItemBody(it: FurnitureItem, env: ItemEnv) {
  currentItems?.push(it);
  const r = it.rot / DEG;
  const fr = new Frame(env.mb, V(it.x * MM, env.y, it.y * MM), V(Math.cos(r), 0, Math.sin(r)), V(-Math.sin(r), 0, Math.cos(r)));
  const roomId = it.roomId ?? currentRoomId;
  switch (it.kind) {
    case 'kitchen':
      kitchen(fr, it.len ?? 3, env.ceilingY, { ...it, backTile: backWallClear(it, env), tileSpan: off('TILE_SPAN') ? null : backWallSpan(it, env, 850, 1450, 9000, ((it.len ?? 3) * 1000) / 2 + 1500) });
      kitchenSides.set(roomId, sideOfRot(it.rot));
      env.lights.push({ pos: fr.point(0, (it.kitchenType ?? 'peninsula') === 'wall' ? 1.0 : 1.3, env.ceilingY - 0.02), kind: 'ceiling', roomId });
      break;
    case 'fridge':
      fr.box('f.fridge', 0, 0, 0.68, 0.7, 0, 1.82);
      fr.box('f.metal', 0.2, 0.7, 0.02, 0.02, 0.9, 0.6);
      break;
    case 'cupboard': {
      const cw = it.w ?? 1.8;
      cupboardRun(fr, 0, 0, cw, 1);
      if (it.shape === 'l') {
        // L 型: 袖（部屋側へ伸びる同じ高さの収納。扉は内側）
        const sg = (it.legSide ?? 'right') === 'right' ? 1 : -1;
        const legL = Math.max(0.9, it.leg ?? 1.8);
        const lu = sg * (cw / 2 - 0.225);
        fr.box('f.kick', lu, 0.49, 0.37, legL - 0.53, 0, 0.1);
        fr.box('f.cabinet', lu, 0.45, 0.45, legL - 0.45, 0.1, 0.8);
        fr.box('f.counter', lu, 0.45, 0.47, legL - 0.44, 0.9, 0.03);
        fr.box('f.joint', lu - sg * (0.225 + 0.003), 0.5, 0.012, legL - 0.55, 0.85, 0.022);
      }
      break;
    }
    case 'hanger':
      hangerPipe(fr, it.w ?? 1.8, it);
      break;
    case 'dining':
      diningSet(fr, 0, 0, env.lights, roomId, env.ceilingY, it.w, it.round, env.hangY);
      break;
    case 'sofa':
      sofa(fr, 0, 0, it.w ?? 2.1, it.shape === 'l' ? { side: it.legSide ?? 'right', depth: Math.max(1.2, it.leg ?? 1.6) } : undefined);
      break;
    case 'coffeeTable':
      coffeeTable(fr, 0, 0, it.w && it.d && !it.round ? { w: it.w, d: it.d } : undefined);
      break;
    case 'tv':
      if (it.mount === 'wall') wallTv(fr, 0, 0, it.w ?? 1.45);
      else tvSet(fr, 0, 0, it.w ?? 1.8);
      break;
    case 'rug':
      rug(fr, 0, 0, it.w ?? 2.2, it.d ?? 1.6);
      break;
    case 'plant': {
      // 図面の植物の記号が天板・低い収納の上にあるとき（キッチンの背面カウンターや食卓の枝もの）は、その上に花器の枝ものを置く。
      // 背の高い収納に重なる記号は読み違いなので置かない（以前は床から木を立てていて、キッチンの壁に葉が茂って見えていた）
      const p = fr.point(0, 0, 0);
      const under = (currentOcc ?? []).filter((o) => o.maxY > 0.3 && p.x > o.minX && p.x < o.maxX && p.z > o.minZ && p.z < o.maxZ);
      // 高さ 2m 以上の指定は、地植えの室内の木（階段の吹抜・階段ヌックのシンボルツリー）
      if ((it.h ?? 0) >= 2) {
        const tree = treeRoom(it, env);
        indoorTree(fr, tree.h, tree.under);
        addProp();
        break;
      }
      if (under.some((o) => o.maxY > 1.15)) break;
      if (inEntranceWay(it, env)) break;
      if (under.length) branchVase(fr, Math.max(...under.map((o) => o.maxY)));
      else plant(fr, 0, 0, it.w ?? 1);
      addProp();
      break;
    }
    case 'chair': {
      const p = fr.point(0, 0, 0);
      currentModels.push({ id: 'modern_arm_chair_01', pos: p, rotY: Math.atan2(fr.inward.x, fr.inward.z), height: 0.82 });
      if (currentPlan) currentPlan.push({ key: 'f.fabric', shape: 'box', cx: p.x, cz: p.z, w: 0.75, d: 0.8, ax: fr.along.x, az: fr.along.z, r: 0, top: 0.8, roomId });
      if (currentOcc) currentOcc.push({ minX: p.x - 0.4, maxX: p.x + 0.4, minZ: p.z - 0.4, maxZ: p.z + 0.4, maxY: p.y + 0.8, baseY: p.y, key: CHAIR_KEY });
      break;
    }
    case 'bed':
      bed(fr, 0, 0, it.w ?? 1.4, twinSide(it));
      break;
    case 'nightstand':
      nightstand(fr, 0, 0, env.lights, roomId);
      break;
    case 'desk':
      desk(fr, 0, 0, it.w);
      break;
    case 'cabinet':
      chest(fr, 0, 0);
      break;
    case 'bookshelf':
      openShelf(fr, 0, 0, it.id);
      break;
    case 'builtin':
      // 寸法で作る造作は、指定の寸法のまま描く（幅を詰める・押し戻すなどの自動の調整を通さない）
      if (it.joinery) {
        joineryFurniture(fr, it.joinery);
        break;
      }
      builtinFurniture(fr, { ...it, d: fitDepthToStairs(it, env, it.d ?? BUILTIN_VARIANTS[it.variant ?? 'wallShelf'].d) }, env.ceilingY, it.variant === 'counter' && it.seats ? openEnds(it, env) : undefined);
      break;
    case 'lowTable':
      fr.box('f.wood', 0, -0.4, 1.2, 0.8, 0.3, 0.05);
      for (const du of [-0.55, 0.55]) for (const dv of [-0.35, 0.35]) fr.box('f.wood', du, dv - 0.03, 0.06, 0.06, 0, 0.3);
      for (const [du, dv] of [
        [-0.35, -0.75],
        [0.35, -0.75],
        [-0.35, 0.75],
        [0.35, 0.75],
      ])
        fr.box('f.fabric2', du, dv - 0.26, 0.52, 0.52, 0.01, 0.07);
      break;
    case 'bath': {
      const tw = it.len ?? 1.6;
      fr.box('f.white', 0, 0, tw, 0.8, 0, 0.55);
      fr.box('f.water', 0, 0.08, tw - 0.16, 0.64, 0.5, 0.02);
      break;
    }
    case 'mirror':
      fr.box('f.mirror', 0, 0.005, 0.45, 0.01, 0.8, 0.8);
      fr.box('f.chrome', 0, 0.02, 0.2, 0.08, 0.7, 0.05);
      break;
    case 'washstand':
      // 作りを選んでいない洗面は、御社の建った家の造作カウンター（選んだ「ユニット」「造作」はそのまま）
      washstand(fr, it.w ?? 0.77, it.washStyle ?? 'unit', it.washStyle == null && wetLook() ? { span: backWallSpan(it, env, 840, 1440), glassAt: (u) => windowBehind(it, env, u) } : undefined, (y, top) => mirrorTop(it, env, it.w ?? 0.77, y, top), it.bowls);
      break;
    case 'washer':
      fr.box('f.white', 0, 0, 0.6, 0.6, 0, 0.9);
      fr.cyl('f.screen', 0, 0.61, 0.17, 0.35, 0.3, 20);
      break;
    case 'toilet':
      if (wetLook()) {
        // 御社の建った家のトイレ: 奥の壁 1 面だけ色（濃いグレー・木目）、小さなペンダント 1 灯 7/9、細い棚板 7/9（事例ライブラリ）。便器はタンクレス。
        // 灯りは形と発光色だけ（光源は足さない）。奥の壁の面は、壁の入隅から入隅まで（窓のある壁には張らない）
        const span = backWallSpan(it, env, 0, 2400);
        if (span) fr.box(WET_ACCENT_KEY, (span.u0 + span.u1) / 2, 0, span.u1 - span.u0, 0.008, 0, Math.max(1, env.ceilingY - 0.002));
        fr.box('f.white', 0, 0.02, 0.36, 0.2, 0, 0.5);
        fr.box('f.white', 0, 0.2, 0.36, 0.4, 0, 0.4);
        fr.cyl('f.white', 0, 0.55, 0.19, 0, 0.4, 20);
        // ふたは、前を丸く（四角い板だと、上から見て箱に見えた）
        fr.box('f.white', 0, 0.2, 0.38, 0.35, 0.4, 0.04);
        fr.cyl('f.white', 0, 0.55, 0.19, 0.4, 0.04, 20);
        const sw = span ? Math.min(0.7, span.u1 - span.u0 - 0.1) : 0.6;
        const su = span ? (span.u0 + span.u1) / 2 : 0;
        fr.box('f.wood', su, 0.008, sw, 0.12, 1.05, 0.025);
        fr.box('f.wood', su, 0.008, sw, 0.12, 1.4, 0.025);
        const lu = span ? Math.max(span.u0 + 0.14, Math.min(span.u1 - 0.14, su + (span.u1 - span.u0) * 0.28)) : 0.25;
        const top = env.ceilingY;
        fr.cyl('f.lamp', lu, 0.24, 0.055, 1.66, 0.1, 14);
        fr.cyl('f.handle', lu, 0.24, 0.016, 1.76, 0.04, 10);
        fr.cyl('f.handle', lu, 0.24, 0.003, 1.8, Math.max(0.05, top - 1.8), 6);
        break;
      }
      fr.box('f.white', 0, 0.02, 0.38, 0.2, 0.45, 0.35); // タンク
      fr.box('f.white', 0, 0.2, 0.36, 0.4, 0, 0.4);
      fr.cyl('f.white', 0, 0.55, 0.19, 0, 0.4, 20);
      fr.box('f.white', 0, 0.2, 0.38, 0.55, 0.4, 0.04);
      fr.box('f.chrome', 0.28, 0.4, 0.12, 0.1, 0.7, 0.05);
      break;
    case 'shoeCabinet':
      // 床から浮かせた靴入れ。下に間接照明（図面のメモ「かまち下靴入れ・間接照明」。納まりの「間接照明」を切ると消える）
      if (focusOn('shoeDoors')) {
        // 扉 3 枚（幅 400。すき間 3mm）。本体はその分だけ奥へ。天板の下は 12mm 空けて影の線を出す。左の 2 枚は両開き、右の 1 枚は左側に取っ手
        const [T, GAP, H] = [0.018, 0.003, 0.838];
        fr.box('f.cabinet', 0, 0, 1.2, 0.38 - T - 0.001, 0.25, 0.85);
        for (const [i, grip] of [1, -1, -1].entries()) {
          const u = (i - 1) * 0.4;
          const pw = 0.4 - GAP;
          fr.mb.box('f.cabinet', fr.point(u, 0.38 - T / 2, 0.25), fr.along, pw, H, T);
          fr.mb.box('f.metal', fr.point(u + grip * (pw / 2 - 0.03), 0.38 + 0.008, 0.25 + H - 0.24), fr.along, 0.01, 0.18, 0.016);
        }
      } else fr.box('f.cabinet', 0, 0, 1.2, 0.38, 0.25, 0.85);
      underGlow(fr, 0, 0, 1.2, 0.38, 0.25);
      fr.box('f.counter', 0, 0, 1.22, 0.4, 1.1, 0.03);
      break;
  }
}

let kitchenSides = new Map<string, Side>();

/** 平面図用: 家具の外形を階ごとに（3D と同じ自動配置） */
export function planFurniture(model: BuildingModel): Map<number, PlanItem[]> {
  const out = new Map<number, PlanItem[]>();
  currentPlan = [];
  try {
    buildFurniture(model);
    const roomFloor = new Map<string, number>();
    for (const f of model.floors) for (const r of f.rooms) roomFloor.set(r.id, f.level);
    for (const it of currentPlan) {
      const lv = roomFloor.get(it.roomId);
      if (lv == null) continue;
      if (!out.has(lv)) out.set(lv, []);
      out.get(lv)!.push(it);
    }
  } finally {
    currentPlan = null;
  }
  return out;
}

function collectBlocked(ctx: RoomCtx, f: Floor, inner: Rect) {
  const tol = 400; // mm
  /** 壁の上の区間 p0–p1 を、部屋の辺ごとの「家具を付けられない区間」に入れる。win = 窓としての重み（0 = 窓でない） */
  const span = (p0: Vec2, p1: Vec2, blocks: boolean, extra: number, win: number, low = false, door = false) => {
    const dx = Math.abs(p1.x - p0.x);
    const dy = Math.abs(p1.y - p0.y);
    const L = Math.hypot(dx, dy) || 1;
    const horiz = dy / L < 0.1;
    const vert = dx / L < 0.1;
    const addH = (side: Side, z: number) => {
      if (Math.abs(p0.y - z) > tol) return;
      const { f: fr } = sideFrame(ctx, side);
      const a = (p0.x * MM - fr.origin.x) * fr.along.x;
      const b = (p1.x * MM - fr.origin.x) * fr.along.x;
      if (blocks) ctx.blocked[side].push([Math.min(a, b) - extra, Math.max(a, b) + extra]);
      if (low) ((ctx.low ??= {})[side] ??= []).push([Math.min(a, b), Math.max(a, b)]);
      if (door) ((ctx.doors ??= {})[side] ??= []).push([Math.min(a, b), Math.max(a, b)]);
      if (win) ctx.windows[side] += Math.abs(b - a) * win;
    };
    const addV = (side: Side, x: number) => {
      if (Math.abs(p0.x - x) > tol) return;
      const { f: fr } = sideFrame(ctx, side);
      const a = (p0.y * MM - fr.origin.z) * fr.along.z;
      const b = (p1.y * MM - fr.origin.z) * fr.along.z;
      if (blocks) ctx.blocked[side].push([Math.min(a, b) - extra, Math.max(a, b) + extra]);
      if (low) ((ctx.low ??= {})[side] ??= []).push([Math.min(a, b), Math.max(a, b)]);
      if (door) ((ctx.doors ??= {})[side] ??= []).push([Math.min(a, b), Math.max(a, b)]);
      if (win) ctx.windows[side] += Math.abs(b - a) * win;
    };
    const within = (v: number, a: number, b: number) => v > a - 200 && v < b + 200;
    if (horiz && (within(p0.x, inner.minX, inner.maxX) || within(p1.x, inner.minX, inner.maxX))) {
      addH('n', inner.minY);
      addH('s', inner.maxY);
    }
    if (vert && (within(p0.y, inner.minY, inner.maxY) || within(p1.y, inner.minY, inner.maxY))) {
      addV('w', inner.minX);
      addV('e', inner.maxX);
    }
  };
  for (const o of f.openings) {
    const w = f.walls.find((w) => w.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const p0 = { x: w.a.x + ux * o.t0, y: w.a.y + uy * o.t0 };
    const p1 = { x: w.a.x + ux * o.t1, y: w.a.y + uy * o.t1 };
    // 低い窓（腰高 > 1.1m）は家具の妨げにならない
    const blocks = !(o.kind === 'window' && o.sill >= 1100);
    span(p0, p1, blocks, o.kind === 'door' ? 0.1 : 0.05, o.kind === 'window' && !o.interior ? (o.windowStyle === 'hakidashi' ? 2 : 1) : 0, false, o.kind === 'door' || o.kind === 'sliding' || o.kind === 'open');
  }
  // 腰壁・手すり壁（天端が 1.5m 未満の壁）: 壁掛けのテレビや背の高い家具を付けると壁の上にはみ出すので、開口と同じに避ける
  for (const w of f.walls) {
    if (w.topMm == null || w.topMm >= 1500 || w.exterior) continue;
    span(w.a, w.b, true, 0.05, 0, true);
  }
  // 壁の無い区間: 部屋の辺（内側の長方形の辺）のうち、その線の上に壁が無い所
  for (const side of ['n', 's', 'e', 'w'] as Side[]) {
    const { f: fr, len } = sideFrame(ctx, side);
    const horiz = side === 'n' || side === 's';
    const line = side === 'n' ? inner.minY : side === 's' ? inner.maxY : side === 'w' ? inner.minX : inner.maxX;
    const cover: [number, number][] = [];
    for (const w of f.walls) {
      const dx = Math.abs(w.b.x - w.a.x);
      const dy = Math.abs(w.b.y - w.a.y);
      const L = Math.hypot(dx, dy) || 1;
      if (horiz ? dy / L >= 0.1 : dx / L >= 0.1) continue;
      if (Math.abs((horiz ? w.a.y : w.a.x) - line) > tol) continue;
      const a = horiz ? (w.a.x * MM - fr.origin.x) * fr.along.x : (w.a.y * MM - fr.origin.z) * fr.along.z;
      const b = horiz ? (w.b.x * MM - fr.origin.x) * fr.along.x : (w.b.y * MM - fr.origin.z) * fr.along.z;
      cover.push([Math.min(a, b), Math.max(a, b)]);
    }
    const gaps = subtractIntervals([-len / 2, len / 2], mergeIntervals(cover, 0.15)).filter(([a, b]) => b - a >= 0.3);
    if (gaps.length) (ctx.open ??= {})[side] = gaps;
  }
}

/** 辺 s の区間 u0〜u1 が腰壁・手すり壁に掛かるか（壁掛けのテレビは、壁の上にはみ出すので付けない） */
function onLowWall(ctx: RoomCtx, s: Side, u0: number, u1: number): boolean {
  return !!ctx.low?.[s]?.some(([a, b]) => a < u1 && b > u0);
}

// ---------------------------------------------------------------------------
// 家具パーツ
// ---------------------------------------------------------------------------

/**
 * 洗面台: ユニット（既定の 750〜1,200 の既製品）か、造作（カウンター＋置き型ボウル＋オープン棚＋壁いっぱいの鏡。
 * ホームランディックの事例で多い、モルタル調の天板と木の棚板）
 */
/** 洗面・トイレを御社の建った家に寄せる（造作カウンター＋丸い鏡＋タイル、タンクレス＋奥の壁の色＋棚板＋小さな灯り）。__NO_WET_LOOK で元の形 */
const wetLook = () => !(globalThis as { __NO_WET_LOOK?: boolean }).__NO_WET_LOOK;
/** トイレの奥の壁の色の面（materials.ts） */
export const WET_ACCENT_KEY = 'f.wetAccent';

/**
 * 家具の背の壁が、左右どこまで続くか（家具の基準点からの距離 m。左は負）。壁の入隅から入隅までの面を張るのに使う。
 * 背の壁から 150 入った所から左右へ線を伸ばし、最初に当たる壁の面まで。壁が分からない・far（3m）以内に当たらない・背の壁に窓や戸があるときは null。
 * reach = 窓・戸を気にする範囲（基準点から左右 mm。広い部屋のキッチンは、遠くの窓を気にしない）
 */
function backWallSpan(it: FurnitureItem, env: ItemEnv, y0Mm: number, y1Mm: number, far = 3000, reach = Infinity): { u0: number; u1: number } | null {
  if (!env.walls || !env.openings) return null;
  const r = it.rot / DEG;
  const ax = Math.cos(r);
  const ay = Math.sin(r);
  const px = it.x - ay * 150;
  const py = it.y + ax * 150;
  const hit = (sx: number, sy: number): number | null => {
    let best: number | null = null;
    for (const w of env.walls!) {
      const ex = w.b.x - w.a.x;
      const ey = w.b.y - w.a.y;
      const den = sx * ey - sy * ex;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((w.a.x - px) * ey - (w.a.y - py) * ex) / den;
      const k = ((w.a.x - px) * sy - (w.a.y - py) * sx) / den;
      if (t <= 0 || k < -0.02 || k > 1.02) continue;
      const d = t - w.thickness / 2 / Math.max(0.2, Math.abs(den) / Math.hypot(ex, ey));
      if (best == null || d < best) best = d;
    }
    return best != null && best > 50 && best < far ? best : null;
  };
  const right = hit(ax, ay);
  const left = hit(-ax, -ay);
  if (right == null || left == null) return null;
  for (const o of env.openings) {
    if (o.kind === 'window' && (o.sill >= y1Mm || o.sill + o.height <= y0Mm)) continue;
    const w = env.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    for (const t of [o.t0, (o.t0 + o.t1) / 2, o.t1]) {
      const qx = w.a.x + ((w.b.x - w.a.x) / L) * t - it.x;
      const qy = w.a.y + ((w.b.y - w.a.y) / L) * t - it.y;
      const u = qx * ax + qy * ay;
      const v = -qx * ay + qy * ax;
      if (u > -left - 100 && u < right + 100 && Math.abs(u) < reach && v > -400 && v < 120) return null;
    }
  }
  return { u0: -(left - 4) / 1000, u1: (right - 4) / 1000 };
}

/**
 * 洗面の背の、基準点から横へ u（m）の所が窓のガラスか（丸い鏡の下端 1.2m より低い所から、鏡の真ん中 1.5m より上まで開いている窓だけ）。
 * 高窓は数えない（鏡は窓の下に掛かる）。__NO_MIRROR_ON_WINDOW で切る
 */
function windowBehind(it: FurnitureItem, env: ItemEnv, u: number): boolean {
  if (off('MIRROR_ON_WINDOW') || !env.openings || !env.walls) return false;
  return env.openings.some((o) => {
    if (o.kind !== 'window' || o.sill > 1200 || o.sill + o.height < 1500) return false;
    const at = alongBack(it, env, o);
    return !!at && at.u0 < u && at.u1 > u;
  });
}

/** 開口が家具の背の壁にあるとき、基準点から左右どこからどこまでか（m）。背の壁に無ければ null */
function alongBack(it: FurnitureItem, env: ItemEnv, o: Opening): { u0: number; u1: number } | null {
  const w = env.walls?.find((x) => x.id === o.wallId);
  if (!w) return null;
  const r = it.rot / DEG;
  const ax = Math.cos(r);
  const ay = Math.sin(r);
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const at = [o.t0, o.t1].map((t) => {
    const qx = w.a.x + ((w.b.x - w.a.x) / L) * t - it.x;
    const qy = w.a.y + ((w.b.y - w.a.y) / L) * t - it.y;
    return { u: (qx * ax + qy * ay) * MM, v: -qx * ay + qy * ax };
  });
  if (!at.every((q) => q.v > -400 && q.v < 120)) return null;
  return { u0: Math.min(at[0].u, at[1].u), u1: Math.max(at[0].u, at[1].u) };
}

/**
 * 壁いっぱいの鏡の上端の高さ（m）。背の窓が鏡に掛かるときは、窓の下に収める（間の照明の帯の分も空ける）。
 * 窓は 3D に出来上がる高さで見る（高窓は上端を天井にそろえる）。鏡と照明の間の 2cm から窓の外の空がのぞき、ちらついて見えていた。
 * 腰高の低い窓（鏡の高さが 40cm 取れない）はそのまま。__NO_MIRROR_UNDER_WINDOW で切る
 */
function mirrorTop(it: FurnitureItem, env: ItemEnv, w: number, y: number, top: number): number {
  if (off('MIRROR_UNDER_WINDOW') || !env.openings || !env.walls || !env.floor) return top;
  const spec = furnitureLighting.spec ?? BUILDER_SPECS[0];
  let t = top;
  for (const o of env.openings) {
    if (o.kind !== 'window') continue;
    const at = alongBack(it, env, o);
    if (!at || at.u1 < -w / 2 + 0.02 || at.u0 > w / 2 - 0.02) continue;
    const eff = effectiveOpening(o, env.floor.ceilingHeight, spec);
    const sill = eff.sill * MM;
    // 照明の帯（下端 = 鏡の上 2cm・厚み 3cm）まで窓の下に
    if (sill + eff.height * MM > y && sill - 0.06 < t && sill - 0.06 >= y + 0.4) t = sill - 0.06;
  }
  return t;
}

/** 四角い鏡。壁から 45 持ち出す（器具の位置が壁の面より少し奥に読めた家で、鏡が壁に埋もれて「鏡の無い洗面」になっていた） */
function mirrorPlate(fr: Frame, w: number, y: number, h: number) {
  if (off('MIRROR_PROUD')) {
    fr.box('f.mirror', 0, 0.005, w, 0.01, y, h);
    return;
  }
  fr.box('f.handle', 0, 0, w - 0.02, 0.036, y + 0.01, h - 0.02);
  fr.box('f.mirror', 0, 0.035, w, 0.01, y, h);
}

function washstand(fr: Frame, w: number, style: 'unit' | 'custom', real?: { span: { u0: number; u1: number } | null; glassAt?: (u: number) => boolean }, topOf: (y: number, top: number) => number = (_, top) => top, drawn?: number[]) {
  if (real) {
    // 御社の建った家の洗面: 造作のカウンター 10/12（木かグレーの天板・下は開けて棚板）、置き型のボウル 8、丸い鏡、タイルの壁（事例ライブラリ）。
    // 木の天板（厚 40）を壁から持ち出し、下に棚板 1 枚。丸い鏡 φ550（中心 1.5m）。タイルはカウンターの上 600 を、壁の入隅から入隅まで
    const d = 0.5;
    fr.box('f.wood', 0, 0, w, d, 0.8, 0.04);
    fr.box('f.wood', 0, 0, w - 0.06, d - 0.1, 0.36, 0.025);
    for (const du of [-w / 2 + 0.015, w / 2 - 0.015]) fr.box('f.wood', du, 0, 0.03, d - 0.1, 0.36, 0.44);
    if (real.span) fr.box(KITCHEN_TILE_KEY, (real.span.u0 + real.span.u1) / 2, 0, real.span.u1 - real.span.u0, 0.01, 0.84, 0.6);
    const bowls = drawn ?? (w >= 1.5 ? [-w / 4, w / 4] : [0]);
    for (const bu of bowls) {
      fr.cyl('f.white', bu, d * 0.55, 0.18, 0.84, 0.11, 24);
      if (real.glassAt?.(bu)) {
        // 窓の前の洗面: 鏡は掛けず（ガラスの前に鏡が浮いて見えた）、水栓は天板から立ち上げる
        fr.cyl('f.handle', bu, 0.05, 0.012, 0.84, 0.3, 10);
        fr.box('f.handle', bu, 0.12, 0.02, 0.16, 1.12, 0.02);
        continue;
      }
      fr.cyl('f.handle', bu, 0.03, 0.012, 0.98, 0.16, 10);
      fr.box('f.handle', bu, 0.1, 0.02, 0.16, 1.12, 0.02);
      // 鏡は壁から 45 持ち出す（器具の位置が壁の面より少し奥に読めた家でも、壁に埋もれない）
      fr.mb.tube('f.handle', fr.point(bu, 0, 1.5), fr.point(bu, 0.045, 1.5), 0.287, 0.287, 32);
      if (off('MIRROR_FLAT')) fr.mb.tube('f.mirror', fr.point(bu, 0.041, 1.5), fr.point(bu, 0.045, 1.5), 0.275, 0.002, 32);
      // 鏡の面は平らな円板（以前は真ん中が 4mm 高い浅い円すいで、映る絵がくさび形に割れていた）
      else fr.mb.polygon('f.mirror', Array.from({ length: 40 }, (_, i) => fr.point(bu + 0.275 * Math.cos((i * Math.PI) / 20), 0.0455, 1.5 + 0.275 * Math.sin((i * Math.PI) / 20))), fr.inward);
    }
    fr.box('f.fabric2', -w / 2 + 0.2, 0.1, 0.26, 0.2, 0.385, 0.08);
    return;
  }
  if (style === 'custom') {
    const d = 0.55;
    // 壁から持ち出したカウンター（天板 H850、t40）と、その下の木のオープン棚（H400）
    fr.box('f.counter', 0, 0, w, d, 0.81, 0.04);
    fr.box('f.cabinet', 0, 0, w, d - 0.03, 0.42, 0.39); // 配管を隠す幕板（天板下の箱）
    fr.box('f.wood', 0, 0, w, d - 0.08, 0.38, 0.03);
    for (const du of [-w / 2 + 0.02, w / 2 - 0.02]) fr.box('f.wood', du, 0, 0.03, d - 0.08, 0.38, 0.45);
    // 置き型ボウル（円筒）と壁出し水栓（黒）
    const bowls = drawn ?? (w >= 1.5 ? [-w / 4, w / 4] : [0]);
    for (const bu of bowls) {
      fr.cyl('f.white', bu, d * 0.55, 0.19, 0.85, 0.12, 24);
      fr.cyl('f.handle', bu, off('MIRROR_PROUD') ? 0.03 : 0.06, 0.012, 1.0, 0.16, 10);
      fr.box('f.handle', bu, 0.1, 0.02, 0.18, 1.15, 0.02);
    }
    // 壁いっぱいの鏡（H800）と、その上の間接照明の帯
    const top = topOf(1.05, 1.85);
    mirrorPlate(fr, w, 1.05, top - 1.05);
    fr.box('f.white', 0, 0.03, w, 0.04, top + 0.02, 0.03);
    // 棚の上の小物（タオル・器）
    fr.box('f.fabric2', -w / 2 + 0.25, 0.1, 0.3, 0.2, 0.41, 0.08);
    fr.cyl('f.white', w / 2 - 0.2, 0.2, 0.06, 0.85, 0.1, 16);
    return;
  }
  fr.box('f.cabinet', 0, 0, w - 0.02, 0.5, 0, 0.78);
  fr.box('f.counter', 0, 0, w, 0.52, 0.78, 0.05);
  fr.box('f.white', 0, 0.1, Math.min(0.45, w - 0.2), 0.32, 0.8, 0.06);
  mirrorPlate(fr, w - 0.05, 1.05, topOf(1.05, 1.9) - 1.05);
  fr.box('f.chrome', 0, 0.05, 0.03, 0.12, 0.83, 0.15);
  if (w >= 1.2) {
    // 幅広のユニットは扉の割りと脇の棚
    fr.box('f.joint', 0, 0.5 - 0.003, 0.004, 0.012, 0.1, 0.6);
  }
}

/**
 * ハンガーパイプ（WIC・ファミリークローゼット）: 壁から 300 の位置に φ32 のパイプを H1,800 で通し、
 * 上に枕棚（D350 H1,850）。掛かった服を数枚（グレー〜生成りの布）
 */
function hangerPipe(fr: Frame, w: number, it: Pick<FurnitureItem, 'd' | 'h' | 'pipe'> = {}) {
  const shelfD = it.d ?? 0.35;
  // パイプは棚板の前寄り（図面の枕棚は奥行 390 に、壁から 280〜300 の二重の破線）
  const vPipe = Math.min(0.3, shelfD - 0.06);
  const shelfY = it.h ?? 1.85;
  const y = shelfY - 0.05;
  if (it.pipe === false) {
    // 枕棚だけ（パイプの注記・二重の破線の無いもの）: 棚板と、壁際の受け桟
    fr.box('f.wood', 0, 0, w, shelfD, shelfY - 0.025, 0.025);
    fr.box('f.wood', 0, 0, w, 0.02, shelfY - 0.07, 0.045);
    return;
  }
  // 端のブラケット（壁から出す L 金物）と、長い場合は中間の吊り金物
  const brackets = [-w / 2 + 0.04, w / 2 - 0.04];
  if (w > 1.6) brackets.push(0);
  for (const bu of brackets) {
    fr.box('f.metal', bu, vPipe / 2, 0.02, vPipe, y - 0.01, 0.02);
    fr.box('f.metal', bu, vPipe, 0.04, 0.04, y - 0.03, 0.06);
  }
  // パイプ（並び方向に寝かせた円筒）
  const a = fr.point(-w / 2, vPipe, y);
  const b = fr.point(w / 2, vPipe, y);
  fr.mb.tube('f.chrome', a, b, 0.016, 0.016, 10);
  // 枕棚
  fr.box('f.wood', 0, 0, w, shelfD, it.h ? shelfY - 0.025 : 1.85, 0.025);
  // 掛かった服: 60〜90 ピッチ、厚さ 30、幅 400、丈 900〜1,100
  const n = Math.max(2, Math.floor((w - 0.2) / 0.11));
  const pitch = (w - 0.2) / n;
  for (let i = 0; i < n; i++) {
    const u = -w / 2 + 0.1 + pitch * (i + 0.5);
    const k = (i * 7) % 5;
    if (k === 2) continue; // 隙間を空けて「詰め込み」に見せない
    const len = 0.85 + ((i * 13) % 4) * 0.08;
    fr.box(k === 0 ? 'f.fabric2' : k === 1 ? 'f.fabric' : k === 3 ? 'f.white' : 'f.handle', u, vPipe, 0.025, 0.4, y - 0.05 - len, len);
    // ハンガーのフック
    fr.box('f.chrome', u, vPipe, 0.006, 0.006, y - 0.05, 0.08);
  }
}

/** カップボード 1 列（床置き H900 の箱＋天板。扉の目地だけ見せる） */
function cupboardRun(fr: Frame, u: number, v: number, cw: number, front: 1 | -1) {
  fr.box('f.kick', u, v + 0.04, cw - 0.08, 0.37, 0, 0.1);
  fr.box('f.cabinet', u, v, cw, 0.45, 0.1, 0.8);
  fr.box('f.counter', u, v, cw, 0.47, 0.9, 0.03);
  const n = Math.max(2, Math.round(cw / 0.6));
  for (let k = 1; k < n; k++) fr.box('f.joint', u - cw / 2 + (cw / n) * k, front > 0 ? v + 0.45 - 0.003 : v - 0.009, 0.004, 0.012, 0.12, 0.76);
}

/** ソファの寸法（m）: 奥行・台の高さ・背の台の厚み・座クッションの厚み・カウチの幅 */
const SOFA = { d: 0.9, baseTop: 0.26, backT: 0.17, seatT: 0.15, chaiseW: 0.95 };

/**
 * 低く奥行きのある、肘のないモジュールソファ（ミノッティ・B&B イタリア系。設計事務所の提案でよく選ばれる形）。
 * 張りぐるみの台（奥に引いた黒い台座で浮かせる）の上に、ふくらんだ座クッション・背にもたせた背クッション。
 * 以前は角を丸めた箱の組み合わせで、座も背もまっすぐな板、置きクッションは垂直に立った板だった（「CG の箱」に見えていた）
 */
function sofa(fr: Frame, u: number, v: number, w: number, chaise?: { side: 'left' | 'right'; depth: number }) {
  const { d, baseTop, backT, seatT } = SOFA;
  const seatY = baseTop - 0.01 + seatT / 2;
  const seatTop = baseTop - 0.01 + seatT;
  // 奥に引いた黒い台座で浮いて見せる
  fr.box('f.metal', u, v + 0.07, w - 0.14, d - 0.14, 0, 0.06);
  fr.box('f.fabric', u, v, w, d, 0.06, baseTop - 0.06); // 張りぐるみの台
  fr.box('f.fabric', u, v, w, backT, baseTop - 0.02, 0.36); // 低い背の台
  // 座の割り: カウチのある側は 1 台分（幅 0.95）、残りを等分
  const sg = chaise ? (chaise.side === 'right' ? 1 : -1) : 0;
  const cw = chaise ? Math.min(SOFA.chaiseW, w - 0.6) : 0;
  const rest = w - cw;
  const n = rest > 2.4 ? 3 : rest > 1.25 ? 2 : 1;
  const sw = rest / n;
  const mods: { cu: number; mw: number; chaise: boolean }[] = [];
  for (let i = 0; i < n; i++) mods.push({ cu: u - sg * (cw / 2) - rest / 2 + sw * (i + 0.5), mw: sw, chaise: false });
  if (chaise) mods.push({ cu: u + sg * (w / 2 - cw / 2), mw: cw, chaise: true });
  const seatV0 = backT - 0.02;
  for (const md of mods) {
    // 座クッション（中央がふくらみ、前の縁は台から少し出る）。カウチは先まで 1 枚
    const front = md.chaise ? chaise!.depth : d + 0.015;
    fr.cushion('f.fabric', md.cu, v + (seatV0 + front) / 2, seatY, md.mw - 0.008, seatT, front - seatV0, { r: 0.045, crownTop: 0.022, crownSide: 0.006, plan: true });
    // 背クッション（背の台にもたせ掛ける）
    fr.cushion('f.fabric', md.cu, v + backT + 0.085, seatTop + 0.215, md.mw - 0.03, 0.18, 0.45, { stand: true, lean: 0.17, r: 0.06, crownTop: 0.035, crownBottom: 0.012, crownSide: 0.01 });
  }
  if (chaise) {
    // L 型: 片側の端に、部屋側へ伸びるカウチ（寝そべれる奥行き）。背は壁側のまま、外側に低い肘
    const cu = u + sg * (w / 2 - cw / 2);
    const cd = chaise.depth - d;
    fr.box('f.metal', cu, v + d - 0.02, cw - 0.14, cd - 0.05, 0, 0.06);
    fr.box('f.fabric', cu, v + d - 0.04, cw, cd + 0.04, 0.06, baseTop - 0.06);
    fr.cushion('f.fabric', cu + sg * (cw / 2 - 0.085), v + d + (cd - 0.06) / 2, seatTop + 0.07, 0.17, 0.2, cd - 0.06, { r: 0.07, crownTop: 0.012, crownSide: 0.008 });
  }
  // 置きクッション・掛け布は置かない（御社のご提案パースのソファは、無地 1 色の低い箱だけ。置きクッションは 0 が基本。
  // 以前は大小 3 つのクッションと掛け布を載せていて、色の違う布が 2 色増え、「片付いた絵」にならなかった。STYLE 8 章）
  // ソファの脇には何も置かない（御社の提案パースは、低いソファとローテーブルだけ。以前はサイドテーブルと花器を添えていて、
  // 手前のソファの横に茶色い台が大きく写っていた）
}

function coffeeTable(fr: Frame, u: number, v: number, rect?: { w: number; d: number }) {
  if (rect && !off('RECT_COFFEE_TABLE')) {
    // 図面に長方形で描いてあるローテーブル: 図面の大きさの石の天板（厚 24）を細い黒の鉄脚 4 本で受ける。上には何も置かない
    const w = Math.max(0.5, Math.min(1.6, rect.w));
    const d = Math.max(0.4, Math.min(1.0, rect.d));
    const c = fr.point(u, v + 0.3, 0);
    const hw = Math.max(w, d) / 2;
    if (currentOcc) currentOcc.push({ minX: c.x - hw, maxX: c.x + hw, minZ: c.z - hw, maxZ: c.z + hw, maxY: c.y + 0.4, baseY: c.y });
    fr.box('f.stoneTop', u, v + 0.3 - d / 2, w, d, 0.34 - 0.024, 0.024);
    for (const su of [-1, 1]) for (const sv of [-1, 1]) fr.box('f.metal', u + su * (w / 2 - 0.06), v + 0.3 + sv * (d / 2 - 0.06) - 0.009, 0.018, 0.018, 0, 0.34 - 0.024);
    return;
  }
  // 石の丸天板（φ900・厚 24）を細い黒の鉄脚 3 本で受けるローテーブル 1 台だけ。天板の上には何も置かない
  // （御社のご提案パース: ローテーブルは「低い 1 台」か「置かない」。本・器は 0。以前は小さな黒いサイドテーブルを重ね、
  //  本 2 冊と花器を載せていた。STYLE 8 章「物を減らす」）。
  // 天板は 56 分割の回転体（実物モデルの 10 角形の天板は、手前に大きく写ると角が見えていた）
  const p = fr.point(u, v + 0.3, 0);
  const cv = v + 0.3;
  if (currentPlan) currentPlan.push({ key: 'f.counter', shape: 'circle', cx: p.x, cz: p.z, w: 0, d: 0, ax: 1, az: 0, r: 0.45, top: 0.34, roomId: currentRoomId });
  if (currentOcc) currentOcc.push({ minX: p.x - 0.5, maxX: p.x + 0.5, minZ: p.z - 0.5, maxZ: p.z + 0.5, maxY: p.y + 0.4, baseY: p.y });
  const R = 0.45;
  const H = 0.34;
  const T = 0.024;
  // 天板: 上の縁を丸め、下の縁は斜めに落として薄く見せる
  fr.lathe('f.stoneTop', u, cv, H - T, [[0, 0], [R - T * 0.9, 0], [R - 0.003, T * 0.55], [R, T * 0.8], [R - 0.004, T], [0, T]], 56);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.5;
    const top = fr.point(u + Math.cos(a) * R * 0.62, cv + Math.sin(a) * R * 0.62, H - T);
    const foot = fr.point(u + Math.cos(a) * R * 0.78, cv + Math.sin(a) * R * 0.78, 0);
    fr.mb.tube('f.metal', foot, top, 0.009, 0.009, 10);
  }
}

/** 家具まわりの間接照明（納まりの「間接照明」と同じ設定。浮かせたテレビボードの下の光）。組み立て前に設定する */
let furnitureLighting: { indirect: boolean; spec?: BuilderSpec } = { indirect: true };
/** spec = 工務店の仕様（窓の上端を天井にそろえるか）。洗面の鏡を、3D に出来上がる窓の下に収めるのに使う */
export function setFurnitureLighting(o: { indirect: boolean; spec?: BuilderSpec }) {
  furnitureLighting = o;
}

/**
 * 浮かせた家具の下の間接照明（御社の施工事例: テレビボードを床から浮かせて、下に光を仕込む）。
 * 奥の光る帯と、床・壁に落ちる光（加算の薄い帯。壁際から手前へ弱くなる）。平面図・当たり判定には入れない
 * @param y 家具の下端の高さ (m)
 */
function underGlow(fr: Frame, u: number, v: number, w: number, d: number, y: number) {
  if (!furnitureLighting.indirect || w < 0.4) return;
  // 奥の光る帯（家具の下の、壁際）
  fr.mb.box('f.cove', fr.point(u, v + 0.04, y - 0.014), fr.along, w - 0.08, 0.012, 0.02);
  // 床に落ちる光: 壁際がいちばん明るく、家具の前 30cm で消える
  const reach = d + 0.3;
  fr.mb.glowPlane('f.coveGlow', fr.point(u, v + reach / 2, 0.003), fr.along, fr.inward.clone().negate(), w - 0.06, reach);
  // 家具の下の壁に当たる光: 家具の下端がいちばん明るい
  fr.mb.glowPlane('f.coveGlow', fr.point(u, v + 0.004, (y - 0.02) / 2), fr.along, new THREE.Vector3(0, 1, 0), w - 0.06, y - 0.02);
}

/** テレビをやめて、浮かせた木のボードと額にする（__NO_TV_BOARD で元の壁掛けテレビ） */
const tvBoard = () => !(globalThis as { __NO_TV_BOARD?: boolean }).__NO_TV_BOARD;
export const ART_KEY = 'f.art';
export const ART_FRAME_KEY = 'f.artFrame';

/**
 * 浮かせた低い木のボード（高さ 350・床から 200・奥行 380）と、その上の壁の額 1 枚（ボードの中心から少し寄せる）。
 * 御社の建った家: 浮かせた木のテレビボード 6/18・額 4/18、テレビそのものが写るのは 1/18（事例ライブラリ）。
 * 形は箱 3 つ（ボード・額の縁・額の中）。onFloor = 足元の影・平面図の外形に数えるか（斜めの壁では数えない）
 */
function woodBoardWithArt(fr: Frame, u: number, v: number, w: number, onFloor: boolean) {
  const bw = Math.max(1.2, Math.min(2.4, w));
  if (onFloor) {
    fr.box('f.wood', u, v, bw, 0.38, 0.2, 0.35);
    underGlow(fr, u, v, bw, 0.38, 0.2);
  } else {
    const c = fr.origin.clone().addScaledVector(fr.along, u).addScaledVector(fr.inward, v + 0.02 + 0.19);
    c.y = fr.origin.y + 0.2;
    fr.mb.box('f.wood', c, fr.along, bw, 0.35, 0.38);
  }
  const au = u - bw * 0.18;
  const at = (key: string, aw: number, ah: number, t: number) => {
    const c = fr.origin.clone().addScaledVector(fr.along, au).addScaledVector(fr.inward, v + 0.012 + t / 2);
    c.y = fr.origin.y + 1.38 - ah / 2;
    fr.mb.box(key, c, fr.along, aw, ah, t);
  };
  at(ART_FRAME_KEY, 0.62, 0.82, 0.02);
  at(ART_KEY, 0.58, 0.78, 0.024);
}

function tvSet(fr: Frame, u: number, v: number, w = 1.8) {
  if (tvBoard()) {
    woodBoardWithArt(fr, u, v, w, true);
    return;
  }
  // 壁付けの浮いた薄いボードと、壁掛けのテレビ（脚や台座を見せない）
  fr.box('f.cabinet', u, v, w, 0.38, 0.28, 0.3);
  underGlow(fr, u, v, w, 0.38, 0.28);
  fr.box('f.screen', u, v + 0.0, 1.3, 0.035, 0.95, 0.75);
  // ボードの上と脇には何も置かない（御社の提案パースのテレビは壁掛けだけで、まわりは壁を見せる）
}

/**
 * 壁掛けのテレビ（台なし）: 図面の四角の長さを画面の幅に（16:9）。画面の中心は床から 1.2m。
 * 御社のご提案（事例02）は、LDK の斜めの壁に黒い画面だけを掛け、下に台を置かない
 */
function wallTv(fr: Frame, u: number, v: number, w = 1.45) {
  if (tvBoard()) {
    woodBoardWithArt(fr, u, v, w * 1.25, false);
    return;
  }
  const sw = Math.max(0.9, Math.min(2.0, w));
  const sh = sw * 0.5625 + 0.02;
  // 画面の板だけ（床に置く家具ではないので、足元の影・平面図の外形には数えない。
  // 斜めの壁に掛けたテレビは、外接の四角が大きくなり、画面の下の宙に影の板が浮いて見えていた）
  const c = fr.origin.clone().addScaledVector(fr.along, u).addScaledVector(fr.inward, v + 0.02 + 0.0175);
  c.y = fr.origin.y + 1.2 - sh / 2;
  fr.mb.box('f.screen', c, fr.along, sw, sh, 0.035);
}

/** 室内の緑の葉（鉢植え・室内の木・花器の枝） */
const POT_LEAF: SprayLook = { leaf: 0.045, slim: 0.42, twigs: 2, perTwig: 9 };
const TREE_LEAF: SprayLook = { leaf: 0.06, slim: 0.44, twigs: 2, perTwig: 5 };
const VASE_LEAF: SprayLook = { leaf: 0.034, slim: 0.5, twigs: 3, perTwig: 6 };
/** 枝先の葉。スイッチ realPlants が入なら 1 枚ずつの形、切なら葉の絵の札。木の形を決める乱数は、どちらでも同じだけ使う */
function spray(fr: Frame, q: THREE.Vector3, size: number, rot: THREE.Euler, look: SprayLook) {
  if (!focusOn('realPlants')) return fr.mb.card('l.leafSpray', q, size, rot);
  const r = mulberry32((Math.round(q.x * 1000) * 73856093) ^ (Math.round(q.y * 1000) * 83492791) ^ (Math.round(q.z * 1000) * 19349663));
  leafSpray(fr.mb, 'l.leafTree', q, size, new THREE.Vector3(Math.sin(rot.y), 0.7, Math.cos(rot.y)), r, look, 0.5 + r() * 1.2);
}

/**
 * 鉢植えの細い木（オリーブ・シマトネリコのように、幹が細く葉がまばらな木）を、丸いつや消しの鉢に。
 * 御社の提案パースの室内の緑は、丸い白い鉢の細い木か、花器の枝もの。以前は小さな多肉植物の実物モデルを 1m に拡大していて、
 * 巨大なアロエのように見えていた。scale 1 で高さ 約 1.7m
 */
export function plant(fr: Frame, u: number, v: number, scale = 1) {
  const p = fr.point(u, v, 0);
  if (currentPlan) currentPlan.push({ key: 'f.pot', shape: 'circle', cx: p.x, cz: p.z, w: 0, d: 0, ax: 1, az: 0, r: 0.3 * scale, top: 1, roomId: currentRoomId });
  const P = (y: number) => p.clone().setY(p.y + y * scale);
  // 鉢: 下すぼまりの丸い形（底 φ26 → 胴 φ40 → 口 φ32）
  fr.mb.tube('f.pot', P(0), P(0.16), 0.13 * scale, 0.2 * scale, 20);
  fr.mb.tube('f.pot', P(0.16), P(0.38), 0.2 * scale, 0.16 * scale, 20);
  fr.mb.cylinder('f.soil', P(0.35), 0.15 * scale, 0.012 * scale, 20);
  // 置き場所ごとに同じ形になる乱数
  let seed = Math.floor((Math.sin(p.x * 12.9898 + p.z * 78.233) * 0.5 + 0.5) * 233279) + 1;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const up = new THREE.Vector3(0, 1, 0);
  const turn = (d: THREE.Vector3, minA: number, maxA: number) => {
    const ax = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.95 ? up : new THREE.Vector3(1, 0, 0)).normalize();
    ax.applyAxisAngle(d, rnd() * Math.PI * 2);
    return d.clone().applyAxisAngle(ax, minA + rnd() * (maxA - minA)).lerp(up, 0.22).normalize();
  };
  const leafSize = 0.24 * scale;
  const leaves = (a: THREE.Vector3, b: THREE.Vector3, n: number) => {
    for (let i = 0; i < n; i++) {
      const q = a.clone().lerp(b, 0.3 + 0.7 * rnd()).add(new THREE.Vector3((rnd() - 0.5) * 0.08, (rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.08).multiplyScalar(scale));
      spray(fr, q, leafSize * (0.75 + rnd() * 0.5), new THREE.Euler((rnd() - 0.5) * 1.4, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.4), POT_LEAF);
    }
  };
  const grow = (a: THREE.Vector3, dir: THREE.Vector3, len: number, r: number, level: number) => {
    const b = a.clone().addScaledVector(dir, len);
    fr.mb.tube('l.trunk', a, b, r, r * 0.72, 6);
    if (level >= 3) {
      leaves(a, b, 3);
      return;
    }
    // 下の方は枝を出さず、幹を見せる（軽やかな樹形）
    if (level >= 1) for (let i = 0; i < 2; i++) grow(a.clone().lerp(b, 0.45 + 0.5 * rnd()), turn(dir, 0.4, 0.85), len * (0.5 + rnd() * 0.15), r * 0.55, level + 1);
    grow(b, turn(dir, 0.05, 0.3), len * (0.62 + rnd() * 0.1), r * 0.72, level + 1);
    if (level >= 2) leaves(a, b, 2);
  };
  // 幹は 2 本（株立ち）。少し外へ傾ける
  for (let i = 0; i < 2; i++) {
    const az = i * Math.PI + rnd() * 1.2;
    const lean = 0.08 + rnd() * 0.1;
    const d0 = new THREE.Vector3(Math.cos(az) * lean, 1, Math.sin(az) * lean).normalize();
    grow(P(0.34).add(new THREE.Vector3(Math.cos(az) * 0.03, 0, Math.sin(az) * 0.03).multiplyScalar(scale)), d0, (0.52 + rnd() * 0.08) * scale, 0.011 * scale, 0);
  }
}

/**
 * 室内の木（地植えの株立ち。アオダモ・シマトネリコ風）: 床の丸い土（砂利）から細い幹が 3 本立ち、上で枝分かれして葉を付ける。
 * 高さ h (m)。階段の吹抜・階段ヌックに立つシンボルツリー（御社のご提案: 階段が木を囲んで回り、玄関からも見える）
 * under(x, z)（m）= 真上に上の階の床がある所。そこへ張り出す枝葉は、幹の方へ寄せる
 */
export function indoorTree(fr: Frame, h: number, under?: (x: number, z: number) => boolean) {
  const p = fr.point(0, 0, 0);
  if (currentPlan) currentPlan.push({ key: 'f.pot', shape: 'circle', cx: p.x, cz: p.z, w: 0, d: 0, ax: 1, az: 0, r: 0.42, top: 1, roomId: currentRoomId });
  // 植え枡: 床と面一の丸い土（φ700）と、細い鉄の縁
  fr.mb.tube('f.metal', p.clone().setY(p.y), p.clone().setY(p.y + 0.016), 0.362, 0.362, 28);
  fr.mb.cylinder('f.soil', p.clone().setY(p.y + 0.012), 0.35, 0.02, 28);
  let seed = Math.floor((Math.sin(p.x * 12.9898 + p.z * 78.233) * 0.5 + 0.5) * 233279) + 1;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const up = new THREE.Vector3(0, 1, 0);
  const turn = (d: THREE.Vector3, minA: number, maxA: number) => {
    const ax = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.95 ? up : new THREE.Vector3(1, 0, 0)).normalize();
    ax.applyAxisAngle(d, rnd() * Math.PI * 2);
    return d.clone().applyAxisAngle(ax, minA + rnd() * (maxA - minA)).lerp(up, 0.2).normalize();
  };
  const leafSize = Math.max(0.26, h * 0.085);
  /** q のまわり pad が床の下に掛かるなら、掛からない所まで幹の方へ寄せる */
  const confine = (q: THREE.Vector3, pad: number): THREE.Vector3 => {
    if (!under) return q;
    const hits = (x: number, z: number) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => under(x + Math.cos((k * Math.PI) / 4) * pad, z + Math.sin((k * Math.PI) / 4) * pad));
    if (!hits(q.x, q.z)) return q;
    // 縁に沿って並ぶように、まず x・z のどちらか片方だけを幹へ寄せてみる
    for (const [kx, kz] of [[1, 0], [0, 1], [1, 1]])
      for (let k = 0.1; k < 1.001; k += 0.1) {
        const x = q.x + (p.x - q.x) * k * kx;
        const z = q.z + (p.z - q.z) * k * kz;
        if (!hits(x, z)) return new THREE.Vector3(x, q.y, z);
      }
    return new THREE.Vector3(p.x, q.y, p.z);
  };
  const leaves = (a: THREE.Vector3, b: THREE.Vector3, n: number) => {
    for (let i = 0; i < n; i++) {
      const q = a.clone().lerp(b, 0.3 + 0.7 * rnd()).add(new THREE.Vector3((rnd() - 0.5) * 0.14, (rnd() - 0.5) * 0.1, (rnd() - 0.5) * 0.14));
      spray(fr, confine(q, leafSize * 0.66), leafSize * (0.75 + rnd() * 0.5), new THREE.Euler((rnd() - 0.5) * 1.5, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.5), TREE_LEAF);
    }
  };
  const grow = (a: THREE.Vector3, dir: THREE.Vector3, len: number, r: number, level: number) => {
    const b = confine(a.clone().addScaledVector(dir, len), 0.05);
    fr.mb.tube('l.trunk', a, b, r, r * 0.72, 7);
    if (level >= 4) {
      leaves(a, b, 5);
      return;
    }
    // 腰の高さより下は枝を出さず、幹を見せる（階段の段越しに幹が見える軽い樹形）。その上は、目の高さから葉が付く
    // （以前は幹の半分の高さまで枝が無く、1 階から見ると裸の幹が 3 本立っているだけに見えていた）
    if (level >= 1) for (let i = 0; i < 2; i++) grow(a.clone().lerp(b, 0.35 + 0.6 * rnd()), turn(dir, 0.4, 0.85), len * (0.5 + rnd() * 0.16), r * 0.55, level + 1);
    grow(b, turn(dir, 0.05, 0.28), len * (0.66 + rnd() * 0.1), r * 0.74, level + 1);
    if (level >= 1) leaves(a, b, level >= 2 ? 4 : 2);
  };
  for (let i = 0; i < 3; i++) {
    const az = (i / 3) * Math.PI * 2 + rnd() * 0.9;
    const lean = 0.07 + rnd() * 0.09;
    const d0 = new THREE.Vector3(Math.cos(az) * lean, 1, Math.sin(az) * lean).normalize();
    const base = p.clone().add(new THREE.Vector3(Math.cos(az) * 0.07, 0.01, Math.sin(az) * 0.07));
    grow(base, d0, h * (0.3 + rnd() * 0.05), 0.02 * (h / 3.2), 0);
  }
}

/** 花器の枝もの（天板・収納の上に置く。高さ 約 60cm）。y0 = 置く面の高さ */
function branchVase(fr: Frame, y0: number) {
  const base = fr.point(0, 0, y0);
  fr.mb.tube('f.white', base, base.clone().setY(base.y + 0.2), 0.05, 0.035, 16);
  let seed = Math.floor((Math.sin(base.x * 12.9898 + base.z * 78.233) * 0.5 + 0.5) * 233279) + 1;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  for (let i = 0; i < 5; i++) {
    const az = (i / 5) * Math.PI * 2 + rnd() * 0.9;
    const lean = 0.18 + rnd() * 0.22;
    const d = new THREE.Vector3(Math.cos(az) * lean, 1, Math.sin(az) * lean).normalize();
    const a = base.clone().setY(base.y + 0.14);
    const b = a.clone().addScaledVector(d, 0.3 + rnd() * 0.18);
    fr.mb.tube('l.trunk', a, b, 0.004, 0.003, 5);
    const c = b.clone().addScaledVector(d.clone().lerp(new THREE.Vector3(Math.cos(az + 0.8), 0.6, Math.sin(az + 0.8)), 0.4).normalize(), 0.12 + rnd() * 0.08);
    fr.mb.tube('l.trunk', b, c, 0.003, 0.002, 5);
    spray(fr, c, 0.11 + rnd() * 0.05, new THREE.Euler((rnd() - 0.5) * 1.2, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.2), VASE_LEAF);
  }
}

function rug(fr: Frame, u: number, v: number, w: number, d: number) {
  fr.box('f.rug', u, v, w, d, 0.002, 0.012);
}

function diningSet(fr: Frame, u: number, v: number, lights: LightPoint[], roomId: string, ceilingY: number, width?: number, drawnRound?: boolean, hangY?: (x: number, y: number) => number) {
  const hangAt = (du: number) => {
    const q = fr.point(du, v, 0);
    return hangY?.(q.x / MM, q.z / MM) ?? ceilingY;
  };
  // v = テーブル中心までの距離。無垢の一枚板（厚 4cm）を 2 枚の板脚で受ける、設計事務所らしい端正なテーブル
  const tw = width ?? 1.8;
  const td = 0.9;
  const perSide = tw >= 2.3 ? 3 : 2;
  // 御社の事例: 4 人掛けは丸テーブル（φ1.2、1 本脚）に Y チェア。6 人掛けは一枚板。
  // 図面に形が描かれていれば（円＋椅子 4 脚 = 丸テーブル／長方形 = 一枚板）、テイストの決まりより図面が先
  const round = drawnRound ?? (vocab.table === 'round' && perSide === 2);
  const RT = Math.min(0.62, Math.max(0.52, tw / 2));
  if (round) {
    // 薄い天板（縁を下へ絞る）を、細い柱と十字の脚で受ける（御社のご提案: 淡いオークの丸い天板に白い 4 本足の脚）
    fr.lathe('f.wood', u, v, 0.685, [[0, 0], [RT - 0.03, 0], [RT - 0.004, 0.014], [RT, 0.024], [RT, 0.034], [RT - 0.003, 0.037], [0, 0.037]], 56);
    fr.cyl('f.tableLeg', u, v, 0.032, 0.02, 0.665, 16);
    fr.cyl('f.tableLeg', u, v, 0.06, 0.655, 0.03, 16);
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + (Math.PI / 2) * k;
      fr.mb.tube('f.tableLeg', fr.point(u, v, 0.03), fr.point(u + Math.cos(a) * 0.34, v + Math.sin(a) * 0.34, 0.014), 0.02, 0.013, 10);
    }
    if (currentPlan) {
      const c = fr.point(u, v, 0);
      currentPlan.push({ key: 'f.wood', shape: 'circle', cx: c.x, cz: c.z, w: 0, d: 0, ax: 1, az: 0, r: RT, top: 0.72, roomId: currentRoomId });
    }
    if (currentOcc) {
      const c = fr.point(u, v, 0);
      currentOcc.push({ minX: c.x - RT, maxX: c.x + RT, minZ: c.z - RT, maxZ: c.z + RT, maxY: 0.72, baseY: fr.origin.y, key: 'f.wood' });
    }
  } else {
    fr.box('f.wood', u, v - td / 2, tw, td, 0.68, 0.04);
    for (const du of [-tw / 2 + 0.22, tw / 2 - 0.22]) fr.box('f.wood', u + du, v - td / 2 + 0.12, 0.04, td - 0.24, 0, 0.68);
  }
  // 天板の上には器を置かない（御社のご提案パース: 本・器は 0。以前は花器・大鉢・重ねた皿・碗を並べていた）。
  // 枝ものを 1 本だけ置くかは、部屋の緑の数を見て配置の側（greenLDK）で決める
  // 椅子: 御社の事例は Y チェア（曲げ木の笠木・Y の背・ペーパーコードの座）。従来は丸脚の軽い木椅子。長いテーブルは 3 脚ずつ
  const pitch = perSide === 3 ? (tw - 0.5) / 2 : 0.9;
  const chairUs = perSide === 3 ? [-pitch, 0, pitch] : [-0.45, 0.45];
  if (round) {
    // 丸テーブルの椅子は 4 方（斜め）から中心を向く（図面の丸テーブルの椅子の並び）
    const c0 = fr.point(u, v, 0);
    c0.y = fr.origin.y;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + (Math.PI / 2) * k;
      const al = fr.along.clone().multiplyScalar(Math.cos(a)).addScaledVector(fr.inward, Math.sin(a));
      const inw = fr.along.clone().multiplyScalar(-Math.sin(a)).addScaledVector(fr.inward, Math.cos(a));
      const cf = new Frame(fr.mb, c0, al, inw);
      if (vocab.chair === 'y') yChair(cf, 0, RT + 0.17, 1);
      else {
        cf.box('f.fabric2', 0, RT + 0.17 - 0.22, 0.43, 0.43, 0.42, 0.045);
        cf.box('f.wood', 0, RT + 0.17 - 0.21, 0.41, 0.41, 0.395, 0.025);
        for (const lu of [-0.17, 0.17]) for (const lv of [-0.17, 0.17]) cf.cyl('f.wood', lu, RT + 0.17 + lv, 0.013, 0, 0.395, 10);
        for (const lu of [-0.17, 0.17]) cf.cyl('f.wood', lu, RT + 0.17 + 0.17, 0.012, 0.395, 0.32, 10);
        cf.box('f.wood', 0, RT + 0.17 + 0.17 - 0.012, 0.4, 0.024, 0.6, 0.12);
      }
    }
  }
  for (const du of round ? [] : chairUs)
    for (const side of [-1, 1]) {
      const cu = u + du;
      const cv = v + side * (td / 2 + 0.2);
      if (vocab.chair === 'y') {
        yChair(fr, cu, cv, side);
        continue;
      }
      // 座（布）と座枠
      fr.box('f.fabric2', cu, cv - 0.22, 0.43, 0.43, 0.42, 0.045);
      fr.box('f.wood', cu, cv - 0.21, 0.41, 0.41, 0.395, 0.025);
      // 丸脚（わずかに外へ開く）
      for (const lu of [-0.17, 0.17]) for (const lv of [-0.17, 0.17]) fr.cyl('f.wood', cu + lu, cv + lv, 0.013, 0, 0.395, 10);
      // 背: 2 本の丸い支柱と、薄い曲げ板
      for (const lu of [-0.17, 0.17]) fr.cyl('f.wood', cu + lu, cv + side * 0.17, 0.012, 0.395, 0.32, 10);
      fr.box('f.wood', cu, cv + side * 0.17 - 0.012, 0.4, 0.024, 0.6, 0.12);
    }
  // ペンダントを描かない（御社の最初の提案パース: 事例36・事例01の内観は、食卓の上に器具を下げていない。以前は黒いドームが
  // 画面の真ん中に下がって、キッチンから見た景色を隠していた）。夜の明かりは天井のダウンライトで
  if (vocab.pendant === 'none') {
    lights.push({ pos: fr.point(u, v, ceilingY - 0.02), kind: 'ceiling', roomId });
    return;
  }
  // ペンダント: 御社の事例は PH 5 風（白）か黒いドームを 1 灯（長いテーブルは 2 灯）。従来は乳白ガラスの球（実物モデル）を 2〜3 灯
  if (vocab.pendant !== 'globes') {
    // 和紙の球は大きいので、長いテーブルでも 1 灯
    const us = tw >= 2.3 && !round && vocab.pendant !== 'paper' ? [-tw / 4, tw / 4] : [0];
    for (const du of us) {
      const y = vocab.pendant === 'paper' ? 1.62 : 1.5;
      pendant(fr, u + du, v, y, hangAt(u + du), vocab.pendant);
      lights.push({ pos: fr.point(u + du, v, y - 0.12), kind: 'pendant', roomId });
    }
    return;
  }
  const n = tw >= 2.3 ? 3 : 2;
  const us = n === 3 ? [-0.62, 0, 0.62] : [-0.42, 0.42];
  for (const du of us) {
    const y = 1.52;
    // 球の直径 ≈ モデルの高さ × 0.4。球が φ25cm ほどになる大きさにし、天井までは細いロッドでつなぐ
    const mh = 0.62;
    const top = y + mh - 0.02;
    currentModels.push({ id: 'modern_ceiling_lamp_01', pos: fr.point(u + du, v, top), rotY: 0, height: mh, anchor: 'top' });
    if (modelsAvailable && hangAt(u + du) > top + 0.02) fr.cyl('f.metal', u + du, v, 0.004, top, hangAt(u + du) - top, 8);
    if (!modelsAvailable) {
      fr.box('f.metal', u + du, v - 0.004, 0.006, 0.006, y + 0.16, hangAt(u + du) - y - 0.16);
      fr.cyl('f.lampShade', u + du, v, 0.11, y, 0.16, 18);
      fr.sphere('f.lamp', u + du, v, y + 0.01, 0.045);
    }
    lights.push({ pos: fr.point(u + du, v, y - 0.1), kind: 'pendant', roomId });
  }
}

/** キッチンの背面の壁のタイル（materials.ts。色の面 1 枚） */
export const KITCHEN_TILE_KEY = 'f.kitchenTile';

/** キッチンの仕上げ（扉が暗い色か）。レンジフードの色（シルバー／ブラック）を扉に合わせるために、組み立て前に設定する */
let kitchenFinish: { dark: boolean; black?: boolean } = { dark: false };
/** 御社の建った家に寄せたキッチン（銀の薄いフード・背面のタイル）を切る点検用の口 */
const kitchenReal = () => !(globalThis as { __NO_KITCHEN_BACK?: boolean }).__NO_KITCHEN_BACK;
export function setKitchenFinish(f: { dark: boolean; black?: boolean }) {
  kitchenFinish = f;
}

/** 家具・照明の語彙（テイストごと）。組み立て前に設定する */
let vocab: { pendant: 'ph5' | 'dome' | 'globes' | 'paper' | 'none'; chair: 'y' | 'light'; table: 'round' | 'plank'; cupboard: 'counter' | 'mix' } = { pendant: 'globes', chair: 'light', table: 'plank', cupboard: 'counter' };
export function setFurnitureVocab(style: { id: string; vocab?: { pendant?: 'ph5' | 'dome' | 'globes' | 'paper' | 'none'; chair?: 'y' | 'light'; table?: 'round' | 'plank'; cupboard?: 'counter' | 'mix' } }) {
  const hl = style.id.startsWith('hl-');
  vocab = {
    pendant: style.vocab?.pendant ?? (hl ? 'ph5' : 'globes'),
    chair: style.vocab?.chair ?? (hl ? 'y' : 'light'),
    table: style.vocab?.table ?? (hl ? 'round' : 'plank'),
    cupboard: style.vocab?.cupboard ?? 'counter',
  };
}

/** 天井から吊る照明（御社の事例の語彙）。y = 器具の下端 */
function pendant(fr: Frame, u: number, v: number, y: number, ceilingY: number, kind: 'ph5' | 'dome' | 'paper') {
  const P = (yy: number) => fr.point(u, v, yy);
  if (kind === 'paper') {
    // 和紙（布）の球: 少しつぶれた球 φ500・高さ 410 に、縦の細い骨。上は黒い口金、下は開いた口に黒い輪。細いコードで吊る
    // （御社のご提案: 事例02の食卓の上・事例37の吹抜。白い内装の明るい LDK に、1 灯だけ大きく下げる）
    const R = 0.25;
    const Hh = 0.41;
    const t0 = Math.asin(0.075 / R);
    const t1 = Math.PI - Math.asin(0.04 / R);
    const prof: [number, number][] = [];
    for (let k = 0; k <= 22; k++) {
      const t = t0 + ((t1 - t0) * k) / 22;
      prof.push([R * Math.sin(t), (Hh / 2) * (1 - Math.cos(t))]);
    }
    const yb = y - (Hh / 2) * (1 - Math.cos(t0));
    fr.lathe('f.shade', u, v, yb, prof, 40);
    // 骨（16 本）: 球の面のすぐ外をなぞる細い線
    for (let m = 0; m < 16; m++) {
      const a = (Math.PI * 2 * m) / 16;
      const pts: V3[] = [];
      for (let k = 0; k <= 10; k++) {
        const t = t0 + ((t1 - t0) * k) / 10;
        const rr = R * Math.sin(t) + 0.0015;
        pts.push(fr.point(u + Math.cos(a) * rr, v + Math.sin(a) * rr, yb + (Hh / 2) * (1 - Math.cos(t))));
      }
      fr.mb.tubePath('f.shadeRib', pts, 0.0016, 4);
    }
    const topY = yb + (Hh / 2) * (1 - Math.cos(t1));
    fr.mb.tube('f.handle', P(y - 0.004), P(y + 0.004), 0.078, 0.078, 24);
    fr.cyl('f.handle', u, v, 0.042, topY - 0.004, 0.03, 16);
    fr.cyl('f.lamp', u, v, 0.045, y + 0.12, 0.08, 14);
    fr.cyl('f.handle', u, v, 0.0025, topY + 0.026, Math.max(0.05, ceilingY - topY - 0.026), 6);
    fr.cyl('f.handle', u, v, 0.045, ceilingY - 0.018, 0.018, 16);
    return;
  }
  if (kind === 'ph5') {
    // PH 5 風: 上の大きな笠（φ50）・中のリング（φ33）・下の小さな笠（φ16）を白で重ね、細いロッドで吊る
    const key = 'f.shade';
    fr.mb.tube(key, P(y + 0.13), P(y + 0.24), 0.25, 0.1, 28);
    fr.mb.tube(key, P(y + 0.07), P(y + 0.12), 0.165, 0.11, 24);
    fr.mb.tube(key, P(y), P(y + 0.05), 0.08, 0.055, 20);
    fr.cyl('f.lamp', u, v, 0.045, y + 0.05, 0.02, 16);
    fr.cyl('f.metal', u, v, 0.004, y + 0.24, Math.max(0.05, ceilingY - y - 0.24), 8);
    fr.cyl('f.metal', u, v, 0.03, ceilingY - 0.015, 0.015, 16);
  } else {
    // 黒いドーム（φ42・高さ 20cm）。内側に温かい光
    const key = 'f.hoodDark';
    fr.mb.tube(key, P(y), P(y + 0.17), 0.21, 0.13, 28);
    fr.cyl(key, u, v, 0.13, y + 0.17, 0.035, 20);
    fr.cyl('f.lamp', u, v, 0.1, y + 0.01, 0.01, 20);
    fr.cyl('f.metal', u, v, 0.005, y + 0.2, Math.max(0.05, ceilingY - y - 0.2), 8);
    fr.cyl('f.metal', u, v, 0.03, ceilingY - 0.015, 0.015, 16);
  }
}

/** Y チェア風の椅子: 丸脚、ペーパーコードの座、半円に曲げた笠木（肘まで）、Y の背 */
function yChair(fr: Frame, cu: number, cv: number, side: number) {
  const W = 0.54;
  const D = 0.5;
  const seatY = 0.43;
  const railY = 0.74;
  const back = cv + side * (D / 2 - 0.04);
  const front = cv - side * (D / 2 - 0.04);
  const lx = W / 2 - 0.035;
  // 座（紙紐の編み。前がわずかに広く、中ほどが少し沈む）と丸い座枠
  fr.box('f.cord', cu, cv - D / 2 + 0.035, W - 0.09, D - 0.09, seatY - 0.018, 0.022);
  for (const lu of [-1, 1]) fr.mb.tube('f.wood', fr.point(cu + lu * lx, front, seatY - 0.012), fr.point(cu + lu * lx, back, seatY - 0.012), 0.014, 0.014, 10);
  for (const v of [front, back]) fr.mb.tube('f.wood', fr.point(cu - lx, v, seatY - 0.012), fr.point(cu + lx, v, seatY - 0.012), 0.014, 0.014, 10);
  // 脚: 前脚は座まで（下へ細くなる）。後ろ脚は座を越えて、外へ開きながら笠木の肘へ伸びる
  // 貫: 前後と左右に 1 本ずつ（脚の間をつなぐ細い丸棒）
  const R = W / 2 - 0.02;
  for (const lu of [-1, 1]) {
    fr.mb.tube('f.wood', fr.point(cu + lu * lx, front, 0), fr.point(cu + lu * lx, front, seatY - 0.012), 0.0125, 0.016, 10);
    fr.mb.tubePath('f.wood', [fr.point(cu + lu * (lx - 0.012), back + side * 0.012, 0), fr.point(cu + lu * lx, back, seatY - 0.012), fr.point(cu + lu * (R * 0.94), cv + side * (D / 2 - 0.02) * 0.62, railY - 0.012)], 0.015, 8);
    fr.mb.tube('f.wood', fr.point(cu + lu * lx, front, 0.2), fr.point(cu + lu * (lx - 0.006), back + side * 0.006, 0.2), 0.009, 0.009, 8);
  }
  fr.mb.tube('f.wood', fr.point(cu - lx, front, 0.27), fr.point(cu + lx, front, 0.27), 0.009, 0.009, 8);
  fr.mb.tube('f.wood', fr.point(cu - lx + 0.008, back + side * 0.008, 0.16), fr.point(cu + lx - 0.008, back + side * 0.008, 0.16), 0.009, 0.009, 8);
  // 笠木: 後ろから両肘へ回る半円（曲げ木）。1 本のなめらかな丸棒にする（短い円柱をつなぐと、継ぎ目が節に見えていた）
  const n = 14;
  const rail: V3[] = [];
  for (let k = 0; k <= n; k++) {
    const a = (Math.PI * k) / n;
    // 肘の先はわずかに下がる
    const drop = 0.012 * Math.pow(Math.abs(Math.cos(a)), 3);
    rail.push(fr.point(cu + Math.cos(a) * R, cv + side * Math.sin(a) * (D / 2 - 0.02), railY - drop));
  }
  fr.mb.tubePath('f.wood', rail, 0.016, 8);
  // Y の背板: 座の後ろ中央から上へ 1 本、途中で 2 本に分かれて笠木へ
  const b0 = fr.point(cu, cv + side * (D / 2 - 0.04), seatY - 0.012);
  const b1 = fr.point(cu, cv + side * (D / 2 - 0.026), seatY + 0.13);
  fr.mb.tube('f.wood', b0, b1, 0.013, 0.011, 8);
  for (const lu of [-1, 1]) fr.mb.tubePath('f.wood', [b1, fr.point(cu + lu * 0.04, cv + side * (D / 2 - 0.02), seatY + 0.2), fr.point(cu + lu * 0.075, cv + side * (D / 2 - 0.02), railY - 0.008)], 0.0105, 8);
}

/**
 * LINE KITCHEN（ホームランディックの標準キッチン）。カタログ・プランニングシートの呼び寸法どおりに作る。
 * - 間口 W2290 / 2440 / 2590（シンクキャビネット 750/900/1050 ＋ 食器洗い機 450 ＋ 加熱機器キャビネット 1050）、高さ H850、キャビネット奥行 650
 * - ペニンシュラ・アイランドはカウンタースタイル: 天板 D750（ダイニング側に 100 の持ち出し）、ダイニング側は FIX パネル
 * - 天板 20mm（ステンレス バイブレーション or 扉同色のメラミン）、フラット扉は取っ手なしで天板の下に手掛けの影の線（LINE）
 * - アンダーシンク W800×D435×H190、IH 3 口 W750、浅型食器洗い機 W450、台輪 H100
 * - レンジフード: 壁付け I 型・Ⅱ型は ASR-3A-9027（薄型・壁掛け）、ペニンシュラ・アイランドは天吊りの箱型（TAJIMA FLBT）。色は扉に合わせてシルバー／ブラック
 * - 背面はカップボード フロアタイプ（D450 H850）＋ 吊戸（H600）、端にトール（H2050 D650）のミックスタイプ。冷蔵庫はその並び
 * - Ⅱ型: 壁に加熱機器キャビネット W1840、対面にシンクキャビネット W1840（D750）
 */
/** 本の並び（棚板の上、幅 w の中に背の違う本を詰め、ところどころ空けて小物を置く） */
function books(fr: Frame, u: number, v: number, w: number, d: number, y: number, maxH: number, seed: number) {
  let s = seed * 9301 + 49297;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const keys = ['f.book1', 'f.book2', 'f.book3', 'f.white'];
  let x = u - w / 2 + 0.03;
  const end = u + w / 2 - 0.03;
  // 段の半分ほどだけ本を詰める（ぎっしりより、余白のある飾り方）
  const fillTo = x + (end - x) * (0.45 + rnd() * 0.35);
  while (x < fillTo) {
    const bw = 0.018 + rnd() * 0.025;
    const bh = Math.min(maxH - 0.03, 0.18 + rnd() * 0.12);
    fr.box(keys[Math.floor(rnd() * keys.length)], x + bw / 2, v + 0.02, bw, Math.min(d - 0.04, 0.16 + rnd() * 0.06), y, bh);
    x += bw + 0.002;
  }
  // 残りに器か観葉植物
  if (end - x > 0.25 && maxH > 0.2) {
    if (rnd() > 0.5) fr.cyl('f.white', (x + end) / 2, v + d / 2, 0.06, y, Math.min(maxH - 0.04, 0.16));
    else {
      fr.cyl('f.pot', (x + end) / 2, v + d / 2, 0.06, y, 0.1);
      fr.sphere('f.leaf', (x + end) / 2, v + d / 2, y + 0.16, 0.08, 1.2);
    }
  }
}

/** 造作家具（形は variant）。奥行方向 v = 0 が壁 */
/**
 * 玄関戸の通り道（戸の幅・戸の面から 0.9m 以内）に立つ鉢植えか。戸の外に描いた植栽・戸の軌跡の円を室内の鉢と読んだもので、
 * 置くと玄関戸をふさいで立つ
 */
function inEntranceWay(it: FurnitureItem, env: ItemEnv): boolean {
  if (!env.openings || !env.walls || off('PLANT_AT_DOOR')) return false;
  return env.openings.some((o) => {
    if (o.kind !== 'entrance') return false;
    const w = env.walls!.find((x) => x.id === o.wallId);
    if (!w) return false;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const t = (it.x - w.a.x) * ux + (it.y - w.a.y) * uy;
    return t > o.t0 - 150 && t < o.t1 + 150 && Math.abs(-(it.x - w.a.x) * uy + (it.y - w.a.y) * ux) < 900;
  });
}

/**
 * 造作のカウンターの左右の端のうち、壁に付いていない端（局所の向き −1 = 左・+1 = 右）。壁が分からないときは空。
 * 端の真ん中から 150mm 以内に壁の面があれば「壁に付いている」
 */
function openEnds(it: FurnitureItem, env: ItemEnv): number[] {
  if (!env.walls || off('COUNTER_LEG')) return [];
  const r = it.rot / DEG;
  const half = ((it.w ?? BUILTIN_VARIANTS.counter.w) * 1000) / 2;
  const mid = ((it.d ?? BUILTIN_VARIANTS.counter.d) * 1000) / 2;
  return [-1, 1].filter((sg) => {
    const px = it.x + Math.cos(r) * half * sg - Math.sin(r) * mid;
    const py = it.y + Math.sin(r) * half * sg + Math.cos(r) * mid;
    return !env.walls!.some((w) => {
      const dx = w.b.x - w.a.x;
      const dy = w.b.y - w.a.y;
      const t = Math.max(0, Math.min(1, ((px - w.a.x) * dx + (py - w.a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - w.a.x - dx * t, py - w.a.y - dy * t) < w.thickness / 2 + 150;
    });
  });
}

function builtinFurniture(fr: Frame, it: FurnitureItem, ceilingY: number, ends?: number[]) {
  const variant = it.variant ?? 'wallShelf';
  const b = BUILTIN_VARIANTS[variant];
  const w = it.w ?? b.w;
  const d = it.d ?? b.d;
  const T = 0.025; // 板厚
  const top = Math.min(ceilingY - 0.005, it.h ?? ceilingY);
  /** 縦板で割ったオープン棚（y0〜y1） */
  const openShelves = (y0: number, y1: number, dd: number, pitch = 0.35, seed = 1) => {
    const n = Math.max(1, Math.round(w / 0.75));
    const cw = w / n;
    for (let i = 0; i <= n; i++) fr.box('f.wood', -w / 2 + i * cw, 0, T, dd, y0, y1 - y0);
    const rows = Math.max(1, Math.round((y1 - y0) / pitch));
    const ph = (y1 - y0) / rows;
    for (let r = 0; r <= rows; r++) fr.box('f.wood', 0, 0, w, dd, Math.min(y1 - T, y0 + r * ph), T);
    for (let r = 0; r < rows; r++)
      for (let i = 0; i < n; i++) if ((r + i + seed) % 3 !== 2) books(fr, -w / 2 + (i + 0.5) * cw, 0, cw - T, dd, y0 + r * ph + T, ph - T, seed * 31 + r * 7 + i);
  };
  switch (variant) {
    case 'wallShelf':
      fr.box('f.wood', 0, 0, w, 0.01, 0, top); // 背板
      openShelves(0, top, d, 0.35, 1);
      break;
    case 'shelfDesk': {
      // 天板 H720 の通しカウンター（奥行 d）と、上部のオープン棚（奥行 300）
      fr.box('f.wood', 0, 0, w, d, 0.7, 0.03);
      fr.box('f.wood', -w / 2 + T / 2, 0, T, d, 0, 0.7);
      fr.box('f.wood', w / 2 - T / 2, 0, T, d, 0, 0.7);
      fr.box('f.cabinet', w / 2 - 0.25, 0, 0.45, d - 0.02, 0.0, 0.7);
      openShelves(1.15, top, 0.3, 0.33, 2);
      fr.cyl('f.handle', -w / 4, d * 0.55, 0.015, 0.73, 0.38);
      fr.sphere('f.shade', -w / 4, d * 0.55, 1.13, 0.07, 0.8);
      break;
    }
    case 'floatTv': {
      // 床から浮かせた箱（H250〜600）、上部に浮き棚 2 段、テレビ。箱の下に間接照明
      fr.box('f.cabinet', 0, 0, w, d, 0.25, 0.35);
      underGlow(fr, 0, 0, w, d, 0.25);
      fr.box('f.joint', 0, d - 0.003, w - 0.02, 0.006, 0.57, 0.01);
      for (let k = 1; k < 3; k++) fr.box('f.joint', -w / 2 + (w / 3) * k, d - 0.003, 0.004, 0.006, 0.27, 0.3);
      fr.box('f.screen', 0, 0.12, Math.min(1.45, w * 0.6), 0.04, 0.85, 0.82);
      for (const y of [1.85, 2.15]) if (y < top - 0.1) {
        fr.box('f.wood', -w / 2 + 0.35, 0, 0.6, 0.22, y, 0.03);
        books(fr, -w / 2 + 0.35, 0, 0.56, 0.22, y + 0.03, 0.24, y * 10);
      }
      break;
    }
    case 'openShelf':
      // 段数が図面にあるとき（「固定棚2段」）は、その数だけ。いちばん上は 1.8 m のまま、350 間隔で下へ
      for (const [i, y] of (it.tiers ? Array.from({ length: Math.min(5, it.tiers) }, (_, k, n = Math.min(5, it.tiers!)) => +(1.8 - 0.35 * (n - 1 - k)).toFixed(2)) : [1.1, 1.45, 1.8]).entries()) {
        fr.box('f.wood', 0, 0, w, d, y, 0.035);
        books(fr, 0, 0, w, d, y + 0.035, 0.3, i + 5);
      }
      break;
    case 'bench':
      fr.box('f.cabinet', 0, 0, w, d, 0.06, 0.34);
      fr.box('f.kick', 0, 0.04, w - 0.08, d - 0.08, 0, 0.06);
      fr.box('f.fabric', 0, 0.02, w - 0.04, d - 0.04, 0.4, 0.05);
      for (const du of [-w / 3, w / 3]) fr.box('f.fabric2', du, 0.02, 0.45, 0.14, 0.45, 0.38);
      break;
    case 'counter': {
      const seats = Math.max(0, Math.min(8, Math.round(it.seats ?? 0)));
      if (!seats) {
        fr.box('f.wood', 0, 0, w, d, 0.7, 0.03);
        for (const du of [-w / 2 + 0.1, w / 2 - 0.1]) fr.box('f.metal', du, 0, 0.02, d - 0.05, 0.62, 0.08);
        fr.box('f.cabinet', w / 2 - 0.25, 0, 0.45, d - 0.02, 0, 0.62);
      } else {
        // カウンター席（図面で、椅子が壁に向かって 1 列に並ぶ造作のカウンター）: 厚さ 40 の板を壁から持ち出す（脚は立てない。足元は空ける）。
        // 壁際に受け桟、板の下に細い鉄の持ち送りを約 1.2m ごと。椅子は図面の数だけ、等間隔に
        fr.box('f.wood', 0, 0, w, d, 0.7, 0.04);
        fr.box('f.wood', 0, 0, w - 0.04, 0.03, 0.655, 0.045);
        const nb = Math.max(2, Math.round(w / 1.2) + 1);
        for (let k = 0; k < nb; k++) {
          const du = -w / 2 + 0.06 + ((w - 0.12) * k) / (nb - 1);
          fr.box('f.metal', du, 0, 0.006, d * 0.7, 0.67, 0.03);
        }
        // 端が壁に付いていないカウンターは、その端に床までの側板（厚 30）。支えが見えないと、板が宙に浮いて見える
        for (const sg of ends ?? []) fr.box('f.wood', sg * (w / 2 - 0.015), 0, 0.03, d - 0.06, 0, 0.7);
        const pitch = seats > 1 ? Math.min(1.15, (w - 0.7) / (seats - 1)) : 0;
        for (let k = 0; k < seats; k++) yChair(fr, (k - (seats - 1) / 2) * pitch, d + 0.2, 1);
      }
      break;
    }
    case 'tallStorage': {
      const n = Math.max(2, Math.round(w / 0.6));
      fr.box('int.shadowGap', 0, 0.04, w - 0.04, d - 0.06, 0, 0.06);
      fr.box('int.door', 0, 0, w, d, 0.06, top - 0.06);
      for (let k = 1; k < n; k++) fr.box('int.doorJoint', -w / 2 + (w / n) * k, d - 0.002, 0.004, 0.004, 0.08, top - 0.12);
      fr.box('int.doorJoint', 0, d - 0.002, w - 0.01, 0.004, 0.95, 0.004);
      break;
    }
    case 'lowShelf':
      fr.box('f.wood', 0, 0, w, d, 0.88, 0.03);
      openShelves(0.0, 0.88, d, 0.42, 3);
      break;
    case 'shelves': {
      // 収納の中の可動棚（図面で、収納・シューズクロークの壁沿いに木の色で塗られた帯）: 側板（両端と約 900 ごと）に棚板 5 段。扉なし・物は置かない
      const n = Math.max(1, Math.round(w / 0.9));
      const cw = w / n;
      const topS = Math.min(top, 2.1);
      for (let i = 0; i <= n; i++) fr.box('f.wood', -w / 2 + i * cw + (i === 0 ? 0.01 : i === n ? -0.01 : 0), 0, 0.02, d, 0, topS);
      // 段数が図面にあるとき（「可動棚7段」）は、その数の棚板を等間隔に。注記が無ければ 5 段
      const n5 = it.tiers ? Array.from({ length: it.tiers }, (_, k) => 0.35 + (1.6 * k) / Math.max(1, it.tiers! - 1)) : [0.35, 0.75, 1.15, 1.55, 1.95];
      // 「可動棚+HP」: いちばん上の棚板だけにして、その下にパイプ
      const ys = it.pipe ? [1.95] : it.tiers === 1 ? [1.15] : n5;
      for (const y of ys) if (y < topS - 0.05) fr.box('f.wood', 0, 0, w - 0.02, d - 0.01, y, 0.02);
      if (it.pipe) fr.mb.tube('f.chrome', fr.point(-w / 2 + 0.02, Math.min(0.3, d * 0.6), 1.85), fr.point(w / 2 - 0.02, Math.min(0.3, d * 0.6), 1.85), 0.016, 0.016, 10);
      break;
    }
  }
}

function kitchen(fr: Frame, len: number, ceilingY: number, opt: Pick<FurnitureItem, 'kitchenType' | 'stoveSide' | 'fridge' | 'hood' | 'd' | 'drawnLen' | 'backLen' | 'backOff' | 'stoveOff'> & { backTile?: boolean; tileSpan?: { u0: number; u1: number } | null } = {}) {
  const type = opt.kitchenType ?? 'peninsula';
  const stoveSign = (opt.stoveSide ?? 'right') === 'right' ? 1 : -1;
  const fridge = opt.fridge ?? 'right';
  const hood = opt.hood !== false;
  // フードは銀のステンレスが基本（御社の建った家: 銀の薄型 9/14・黒 3・白 2。濃いグレーの面材でも銀）。真っ黒な面材のときだけ黒
  const real = kitchenReal();
  const hoodKey = (real ? kitchenFinish.black : kitchenFinish.dark) ? 'f.hoodDark' : 'f.hoodSilver';
  const H = 0.85;
  const TOP = 0.02;
  const KICK = 0.1;
  const D = 0.65;
  /** 手掛けの影の線・扉の目地（扉面から 3mm 出した細い帯。色は面材の影 = 'f.joint'。黒い線にしない） */
  const lineH = (u: number, v: number, w: number, y: number, h: number, dir: 1 | -1) => fr.box('f.joint', u, dir > 0 ? v - 0.003 : v - 0.009, w, 0.012, y, h);
  /**
   * キャビネット本体: 台輪（奥に引く）・箱・天板・手掛けの線・扉の目地。
   * front = 扉の面がある側（+1: 室内側 v+d, -1: 壁側 v）。sections = 扉の割り（幅と引出し段数）。topD = 天板の奥行（持ち出し分を含む）
   */
  const cabinet = (u: number, v: number, w: number, d: number, sections: { w: number; rows: number }[], front: 1 | -1, topD = d, topShift = 0) => {
    fr.box('f.kick', u, v + 0.04, w - 0.08, d - 0.08, 0, KICK);
    fr.box('f.cabinet', u, v, w, d, KICK, H - KICK - TOP);
    fr.box('f.counter', u, v + topShift, w, topD, H - TOP, TOP);
    const face = front > 0 ? v + d : v;
    // 手掛け（天板のすぐ下、間口いっぱい）
    lineH(u, face, w - 0.02, H - TOP - 0.03, 0.022, front);
    // 扉の割り: 縦目地と引出しの段
    let x = u - w / 2 + 0.02;
    sections.forEach((sec, i) => {
      if (i > 0) fr.box('f.joint', x, front > 0 ? face - 0.003 : face - 0.009, 0.004, 0.012, KICK + 0.01, H - KICK - TOP - 0.05);
      const body = H - KICK - TOP - 0.03;
      for (let r = 1; r < sec.rows; r++) {
        // 1 段目は浅い引出し（天板下 170）、残りを等分
        const y = r === 1 ? H - TOP - 0.03 - 0.17 : KICK + ((body - 0.17) * (sec.rows - r)) / (sec.rows - 1);
        lineH(x + sec.w / 2, face, sec.w - 0.01, y, 0.006, front);
      }
      x += sec.w;
    });
  };
  /** 間口の呼称と扉の割り（右シンクのとき左から: シンク / 食器洗い機 / 加熱機器） */
  const sizing = (avail: number) => {
    const W = kitchenWidth(avail);
    const sinkW = W === 2.59 ? 1.05 : W === 2.44 ? 0.9 : 0.75;
    const secs = [
      { w: sinkW, rows: 2 },
      { w: 0.45, rows: 1 },
      { w: 1.05, rows: 3 },
    ];
    return { W, secs: stoveSign > 0 ? secs : secs.slice().reverse(), sinkU: stoveSign * -(W / 2 - sinkW / 2), stoveU: stoveSign * (W / 2 - 0.525) };
  };
  /** アンダーシンク（天板に穴を開け、ステンレスの槽を下げる）と水栓 */
  const sink = (u: number, v: number, topD: number, faucetV: number) => {
    const sw = 0.8;
    const sd = 0.435;
    // 槽（ステンレス）: 天板より 10mm 下から H190
    fr.box('f.stainless', u, v + (topD - sd) / 2, sw, sd, H - 0.2, 0.19);
    fr.box('f.carcass', u, v + (topD - sd) / 2 + 0.01, sw - 0.02, sd - 0.02, H - 0.19, 0.17);
    // 水栓（グースネック・クローム）: 細い管を、立ち上がりから吐水口までひと続きの弧で曲げる。
    // 以前は円柱と四角い箱の組み合わせで、キッチンの中から撮ると手前に角ばった箱が大きく写っていた
    const fu = u + 0.3;
    const dv = faucetV >= (topD - sd) / 2 + v + sd / 2 ? -1 : 1; // 槽のある側へ曲げる
    fr.cyl('f.chrome', fu, faucetV, 0.024, H, 0.012, 20);
    fr.mb.tubePath(
      'f.chrome',
      [fr.point(fu, faucetV, H + 0.01), fr.point(fu, faucetV, H + 0.2), fr.point(fu, faucetV + dv * 0.025, H + 0.285), fr.point(fu, faucetV + dv * 0.095, H + 0.325), fr.point(fu, faucetV + dv * 0.165, H + 0.295), fr.point(fu, faucetV + dv * 0.19, H + 0.225)],
      0.0115,
      10,
    );
    // レバー（横に出る細い棒）
    fr.mb.tube('f.chrome', fr.point(fu + 0.012, faucetV, H + 0.075), fr.point(fu + 0.075, faucetV, H + 0.1), 0.006, 0.005, 8);
    // 構図の手掛かり: 水栓の位置（キッチンの中からの構図で、水栓が画面の真ん中に来ないようにする）
    if (currentOcc) {
      const c = fr.point(fu, faucetV, 0);
      currentOcc.push({ minX: c.x - 0.03, maxX: c.x + 0.03, minZ: c.z - 0.03, maxZ: c.z + 0.03, maxY: H + 0.33, baseY: fr.origin.y + H, key: 'f.chrome' });
    }
  };
  /** IH 3 口（黒ガラス、天板に落とし込み） */
  const ih = (u: number, v: number, topD: number) => {
    fr.box('f.screen', u, v + (topD - 0.52) / 2, 0.75, 0.52, H - 0.002, 0.006);
    for (const du of [-0.2, 0.2]) fr.cyl('f.handle', u + du, v + topD / 2 + 0.08, 0.09, H + 0.004, 0.001, 20);
    fr.cyl('f.handle', u, v + topD / 2 - 0.1, 0.08, H + 0.004, 0.001, 20);
  };
  /** 壁掛けの薄型フード（御社の事例: 横長の薄い箱 W900 D480 H110、ダクトは壁・天井内で見せない。黒が基本） */
  const wallHood = (u: number) => {
    fr.box(hoodKey, u, 0.02, 0.9, 0.48, 1.58, 0.11);
    fr.box(hoodKey, u, 0.02, 0.86, 0.3, 1.69, 0.02);
  };
  /** 天吊りの箱型フード（ペニンシュラ・アイランド: W900 D500 H220 の薄い箱＋細いダクトカバー。黒） */
  const ceilingHood = (u: number, v: number) => {
    // 薄い板のフード（W900 D550 厚 45）の上に、ひと回り小さい箱と細いダクトカバー。
    // 以前は厚み 220 の箱で、対面キッチンの上に重い塊が下がって見えていた（御社のご提案は、薄い板が浮いて見えるフード）
    fr.box(hoodKey, u, v - 0.275, 0.9, 0.55, 1.62, 0.045);
    // 御社の建った家のフードは、薄い板 1 枚と細いダクトだけ（中段の箱は無い）
    if (real) {
      fr.box(hoodKey, u, v - 0.1, 0.2, 0.2, 1.665, Math.max(0.05, ceilingY - 1.665));
      return;
    }
    fr.box(hoodKey, u, v - 0.2, 0.62, 0.4, 1.665, 0.1);
    fr.box(hoodKey, u, v - 0.1, 0.2, 0.2, 1.765, Math.max(0.05, ceilingY - 1.765));
  };
  // 天板の上には何も置かない（御社のご提案パース: キッチンの天板の上は 0 点。以前は黒いトレー・鉢・湯のみを置いていた。
  // STYLE 8 章「物を減らす」）
  /** 冷蔵庫（扉面が平らな W680 D700 H1820） */
  const fridgeBox = (u: number) => {
    fr.box('f.fridge', u, 0.02, 0.68, 0.7, 0, 1.82);
    fr.box('f.handle', u - 0.3, 0.72, 0.012, 0.012, 0.95, 0.5);
  };
  /**
   * 背面収納: カップボード フロアタイプ（D450 H850）＋吊戸（D350 H600 上端 2050）、冷蔵庫と反対の端にトール（D650 H2050）
   * wallW = 使える壁の長さ。冷蔵庫は fridge の側の端
   */
  const backStorage = (wallW: number, withTall = true) => {
    if (vocab.cupboard === 'counter') {
      // 背面カウンター（D450 H850・扉は取っ手なし）と、壁から持ち出した棚板 2 枚（高さをずらして左右に寄せる）。吊戸・トールは付けない。
      // 御社のご提案（事例02・事例01・事例37）の背面は、腰の高さのカウンターと、何も無い壁（棚板かタイル）。
      // 以前は吊戸と背の高い収納を並べていて、キッチンの奥が箱で埋まって見えていた
      const fw0 = fridge === 'none' ? 0 : 0.72;
      const fs = fridge === 'right' ? 1 : -1;
      const cupW = Math.max(0.9, Math.min(3.6, wallW - fw0));
      const cu = fw0 ? -fs * (fw0 / 2) : 0;
      const n = Math.max(2, Math.round(cupW / 0.9));
      cabinet(cu, 0.02, cupW, 0.45, Array.from({ length: n }, () => ({ w: cupW / n, rows: 2 })), 1);
      const sw = Math.min(1.5, cupW * 0.56);
      if (real && opt.backTile) {
        // 背面の壁はタイル（カウンターの天端から 600）と、その上に木の棚板 1 枚（御社の建った家: 背面のタイル 8/18・木の棚板 6/18）。
        // タイルは色の面 1 枚（目地は同色）。背面の壁に窓・戸がある所には張らない（emitItemBody で確かめた backTile）
        // 横は冷蔵庫の裏まで続け、壁の入隅が 0.6m 以内なら入隅まで張る（収納の幅で切れると、壁に四角い板を貼ったように見える）
        const span = opt.tileSpan;
        const e0 = Math.min(cu - cupW / 2, fs < 0 && span ? cu - cupW / 2 - fw0 : Infinity);
        const e1 = Math.max(cu + cupW / 2, fs > 0 && span ? cu + cupW / 2 + fw0 : -Infinity);
        const t0 = span ? (e0 - span.u0 < 0.6 ? span.u0 : e0) : e0;
        const t1 = span ? (span.u1 - e1 < 0.6 ? span.u1 : e1) : e1;
        fr.box(KITCHEN_TILE_KEY, (t0 + t1) / 2, 0, t1 - t0, 0.012, H, 0.6);
        const sl = Math.min(1.8, Math.max(0.9, cupW * 0.7));
        fr.box('f.wood', cu, 0, sl, 0.25, 1.5, 0.03);
      } else {
        fr.box('f.wood', cu - cupW / 2 + sw / 2 + 0.08, 0, sw, 0.24, 1.52, 0.03);
        fr.box('f.wood', cu + cupW / 2 - sw / 2 - 0.08, 0, sw, 0.24, 1.3, 0.03);
      }
      if (fw0) fridgeBox(cu + fs * (cupW / 2 + fw0 / 2));
      return;
    }
    const fw = fridge === 'none' ? 0 : 0.72;
    const tallW = withTall ? 0.9 : 0;
    const cupW = Math.max(0.9, Math.min(2.74, wallW - fw - tallW));
    const fSign = fridge === 'right' ? 1 : -1;
    const x0 = -wallW / 2;
    // 並び（左から）: 冷蔵庫が左なら 冷蔵庫 / カップボード / トール、右なら トール / カップボード / 冷蔵庫
    const order = fSign < 0 ? ['fridge', 'cup', 'tall'] : ['tall', 'cup', 'fridge'];
    let x = x0 + (wallW - fw - tallW - cupW) / 2;
    for (const part of order) {
      if (part === 'fridge' && fw) {
        fridgeBox(x + fw / 2);
        x += fw;
      } else if (part === 'cup') {
        const n = Math.max(2, Math.round(cupW / 0.9));
        const secs = Array.from({ length: n }, () => ({ w: cupW / n, rows: 2 }));
        cabinet(x + cupW / 2, 0.02, cupW, 0.45, secs, 1);
        // 吊戸（扉同材、取っ手なし）
        fr.box('f.cabinet', x + cupW / 2, 0.02, cupW, 0.35, 1.45, 0.6);
        lineH(x + cupW / 2, 0.37, cupW - 0.02, 1.47, 0.02, 1);
        for (let k = 1; k < n; k++) fr.box('f.joint', x + (cupW / n) * k, 0.37 - 0.003, 0.004, 0.012, 1.5, 0.5);
        x += cupW;
      } else if (part === 'tall' && tallW) {
        fr.box('f.kick', x + tallW / 2, 0.06, tallW - 0.08, 0.57, 0, KICK);
        fr.box('f.cabinet', x + tallW / 2, 0.02, tallW, 0.65, KICK, 2.05 - KICK);
        fr.box('f.joint', x + tallW / 2, 0.67 - 0.003, 0.004, 0.012, 0.15, 1.85);
        lineH(x + tallW / 2, 0.67, tallW - 0.02, 1.0, 0.012, 1);
        x += tallW;
      }
    }
  };

  if (type === 'wall') {
    // 壁付け I 型: 壁沿いにキッチン、その端に冷蔵庫。吊戸は加熱機器側がフィラー
    const fw = fridge === 'none' ? 0 : 0.72;
    const drawnW = drawnWallWidth(opt);
    const { W, secs, sinkU, stoveU } = drawnW ? drawnSizing(drawnW, stoveSign) : sizing(Math.min(len - 0.3, 3.2) - fw);
    const cu = fridge === 'none' || drawnW ? 0 : (fridge === 'right' ? -1 : 1) * (fw / 2);
    cabinet(cu, 0.02, W, D, secs, 1);
    sink(cu + sinkU, 0.02, D, 0.02 + 0.08);
    ih(cu + stoveU, 0.02, D);
    // 吊戸はシンク側だけ。加熱機器の上は壁を見せて薄型フードだけ（御社の事例: フードの周りに箱を付けない）
    const upW = W - 1.05 - 0.08;
    if (upW >= 0.6) {
      const uc = cu - stoveSign * ((1.05 + 0.08) / 2);
      fr.box('f.cabinet', uc, 0.02, upW, 0.35, 1.45, 0.6);
      lineH(uc, 0.37, upW - 0.02, 1.47, 0.02, 1);
    }
    if (hood) wallHood(cu + stoveU);
    if (fw) fridgeBox(cu + (fridge === 'right' ? 1 : -1) * (W / 2 + fw / 2));
    return;
  }
  const wallW = Math.min(len - 0.3, 3.4);
  if (type === 'l') {
    // L 型: 壁沿いにシンク（吊戸つき）、コンロ側の端から袖（D650）を部屋側へ伸ばして加熱機器
    const legL = opt.d ? Math.max(1.5, Math.min(2.8, opt.d)) : 2.1;
    const W = Math.min(wallW, 2.75);
    const cu = 0;
    const legU = cu + stoveSign * (W / 2 - D / 2);
    // 壁側（シンク）: 袖と重なる角は袖が受ける
    const mainW = W - D;
    const mainU = cu - stoveSign * (D / 2);
    const n = Math.max(2, Math.round(mainW / 0.6));
    cabinet(mainU, 0.02, mainW, D, Array.from({ length: n }, (_, i) => ({ w: mainW / n, rows: i === 0 ? 2 : 3 })), 1);
    sink(mainU - stoveSign * (mainW / 2 - 0.55), 0.02, D, 0.02 + 0.08);
    fr.box('f.cabinet', mainU, 0.02, mainW, 0.35, 1.45, 0.6);
    lineH(mainU, 0.37, mainW - 0.02, 1.47, 0.02, 1);
    // 袖（角から部屋側へ）: 扉は内側（シンク側）
    fr.box('f.kick', legU, 0.06, D - 0.08, legL - 0.08, 0, KICK);
    fr.box('f.cabinet', legU, 0.02, D, legL, KICK, H - KICK - TOP);
    fr.box('f.counter', legU, 0.02, D, legL, H - TOP, TOP);
    fr.box('f.joint', legU - stoveSign * (D / 2 + 0.003), 0.04, 0.012, legL - 0.06, H - TOP - 0.05, 0.022);
    const ihV = 0.02 + Math.min(legL - 0.45, 1.05);
    fr.box('f.screen', legU, ihV - 0.375, 0.52, 0.75, H - 0.002, 0.006);
    for (const dv of [-0.2, 0.2]) fr.cyl('f.handle', legU + 0.08 * stoveSign, ihV + dv, 0.09, H + 0.004, 0.001, 20);
    if (hood) {
      fr.box(hoodKey, legU, ihV - 0.45, 0.5, 0.9, 1.66, 0.22);
      fr.box(hoodKey, legU, ihV - 0.11, 0.22, 0.22, 1.88, Math.max(0.05, ceilingY - 1.88));
    }
    if (fridge !== 'none') fridgeBox(cu - stoveSign * (W / 2 + 0.36));
    return;
  }
  if (type === 'two') {
    const tw = twoDrawn(opt);
    if (tw) {
      // 図面どおりのⅡ型: 壁側は図面の長さの 1 列（コンロは図面の位置）、対面は図面の長さのシンクの台（基準点の正面）。
      // 以前はどちらも W1,840 の箱で、壁側が 3.5m ある・島が壁側の端に寄っている図面を表せなかった
      const n = Math.max(2, Math.round(tw.backLen / 0.9));
      cabinet(tw.backOff, 0.02, tw.backLen, D, Array.from({ length: n }, () => ({ w: tw.backLen / n, rows: 3 })), 1);
      ih(tw.stoveU, 0.02, D);
      if (hood) wallHood(tw.stoveU);
      const cv = counterCenterV('two', opt.d);
      const iw = tw.islandLen;
      cabinet(0, cv - D / 2, iw, D, iw >= 1.7 ? [{ w: iw - 0.84, rows: 2 }, { w: 0.84, rows: 1 }] : [{ w: iw, rows: 2 }], -1, 0.75, 0.05);
      sink(iw >= 2.0 ? -stoveSign * 0.3 : 0, cv - D / 2 + 0.1, 0.65, cv + 0.3);
      return;
    }
    // Ⅱ型: 壁に加熱機器キャビネット W1840、対面にシンクキャビネット W1840（カウンタースタイル D750）
    const su = twoCenterU(len, stoveSign);
    cabinet(su, 0.02, 1.84, D, [{ w: 0.9, rows: 3 }, { w: 0.9, rows: 3 }], 1);
    ih(su, 0.02, D);
    if (hood) wallHood(su);
    // 壁の残りにカップボードと冷蔵庫
    const restW = wallW - 1.84 - 0.05;
    if (restW >= 1.2) {
      const rc = -stoveSign * (wallW / 2 - restW / 2);
      const fw = fridge === 'none' ? 0 : 0.72;
      const cupW = Math.max(0.6, restW - fw);
      const fridgeFirst = (fridge === 'right' ? 1 : -1) === stoveSign ? false : true;
      const cx = rc + (fridgeFirst ? 1 : -1) * stoveSign * (fw / 2);
      cabinet(cx, 0.02, cupW, 0.45, [{ w: cupW / 2, rows: 2 }, { w: cupW / 2, rows: 2 }], 1);
      fr.box('f.cabinet', cx, 0.02, cupW, 0.35, 1.45, 0.6);
      lineH(cx, 0.37, cupW - 0.02, 1.47, 0.02, 1);
      if (fw) fridgeBox(rc - (fridgeFirst ? 1 : -1) * stoveSign * (cupW / 2));
    }
    const cv = counterCenterV('two', opt.d);
    cabinet(su, cv - D / 2, 1.84, D, [{ w: 1.0, rows: 2 }, { w: 0.84, rows: 1 }], -1, 0.75, 0.05);
    sink(su - stoveSign * 0.3, cv - D / 2 + 0.1, 0.65, cv + 0.3);
    return;
  }
  // ペニンシュラ・アイランド: 背面収納 ＋ 対面のキッチン（カウンタースタイル D750）
  backStorage(wallW, true);
  const { W, secs, sinkU, stoveU } = sizing(Math.min(len - 0.4, 3.0));
  const cv = counterCenterV(type === 'island' ? 'island' : 'peninsula', opt.d);
  if (type === 'island') {
    // アイランド: 四方が空く。ダイニング側へ天板を 300 持ち出してカウンター席（スツール 2 脚）。天板は厚く見せる
    cabinet(0, cv - D / 2, W, D, secs, -1, D + 0.3, 0.15);
    fr.box('f.counter', 0, cv - D / 2 + 0.15 - 0.02, W, D + 0.3 + 0.04, H - TOP - 0.03, 0.03);
    for (const du of [-W / 4, W / 4]) {
      fr.cyl('f.handle', du, cv + D / 2 + 0.55, 0.02, 0, 0.66, 10);
      fr.cyl('f.fabric2', du, cv + D / 2 + 0.55, 0.17, 0.66, 0.05, 20);
      fr.cyl('f.handle', du, cv + D / 2 + 0.55, 0.2, 0, 0.015, 20);
    }
  } else {
    // ペニンシュラ（フラット対面）: 天板は 1 枚の平らな面（D750）。ダイニング側は、扉と同じ面材の化粧パネル 3 枚（取っ手なし）。
    // 以前はダイニング側に腰壁（H1,050）を立てて天板をかぶせていたが、御社のご提案のキッチンは、手元を隠さない平らな対面
    const PB = 0.085;
    cabinet(0, cv - D / 2, W, D, secs, -1, D + PB + 0.02, -0.01);
    fr.box('f.kick', 0, cv + D / 2 + 0.005, W - 0.06, PB - 0.03, 0, KICK);
    fr.box('f.cabinet', 0, cv + D / 2, W, PB, KICK, H - KICK - TOP);
    for (let k = 1; k < 3; k++) fr.box('f.joint', -W / 2 + (W / 3) * k, cv + D / 2 + PB - 0.003, 0.004, 0.012, KICK + 0.01, H - KICK - TOP - 0.02);
    // 壁側の端のパネル
    const endU = stoveSign * (W / 2 + 0.01);
    fr.box('f.cabinet', endU, cv - D / 2, 0.02, D + PB, 0, H - TOP);
  }
  sink(sinkU, cv - D / 2 + 0.1, 0.65, cv + 0.3);
  ih(stoveU, cv - D / 2, D);
  if (hood) ceilingHood(stoveU, cv);
}

/**
 * LDK・居間: まず K → D → L を部屋の内側の矩形に並べる（layoutLDKMain）。それでソファが置けなかった 8 帖以上の LDK・居間は、
 * 部屋の外形の壁を 1 枚ずつ当たって、テレビの壁とソファの置ける所を探す（layoutLivingFree）。
 * 以前は L 字の LDK・キッチンが矩形の外にある LDK で「居間の余地なし」となり、20〜30 帖の LDK にソファが無かった（第 4 部 種類 10）
 */
function layoutLDK(ctx: RoomCtx, model: BuildingModel, f: Floor) {
  layoutLDKMain(ctx, model, f);
  if (off('LIVING_FREE')) return;
  if (ctx.room.type !== 'ldk' && ctx.room.type !== 'living') return;
  // LDK は 8 帖から、居間だけの部屋は 6 帖弱から
  if ((ctx.room.area ?? 0) < (ctx.room.type === 'living' && !off('SECOND_LIVING') ? 9 : 13)) return;
  if (currentItems?.some((it) => it.roomId === ctx.room.id && it.kind === 'sofa')) return;
  // 分かれた LDK のキッチン側には置かない（居間はリビング側）
  if (/キッチン側/.test(ctx.room.name) && f.rooms.some((r) => r !== ctx.room && r.type === 'living' && /リビング側/.test(r.name))) return;
  layoutLivingFree(ctx, f);
}

/** 四角形（基準点・向き・幅・奥行）が、部屋の中で空いているか（部屋の外・家具・階段・戸の前に掛からない） */
function rectFree(ctx: RoomCtx, x: number, y: number, rot: number, w: number, d: number, doors = true, ignore?: FurnitureKind): boolean {
  if (!ctx.env.floor || !currentItems) return true;
  const it: FurnitureItem = { id: '?', kind: 'cabinet', x: Math.round(x), y: Math.round(y), rot, roomId: ctx.room.id };
  const r = itemFaults(it, ctx.env.floor, ignore ? currentItems.filter((q) => q.kind !== ignore) : currentItems, (q) => (q === it ? { w, d, v0: 0 } : furnitureFootprint(q)), { room: ctx.room, doors, stairs: true });
  return faultsOk(r, { doors });
}

/**
 * 居間を、部屋の外形の壁から探して置く: 開口の無い壁（2m 以上・天井までの壁）にテレビ、その正面 2.6〜3.3m にソファ
 * （向かいの壁が近ければ壁に付ける）、間にローテーブル。キッチン・食卓から遠い所を選ぶ。
 * 図面に壁掛けのテレビが描いてあれば、その正面にソファを置く。置けたら true
 */
function layoutLivingFree(ctx: RoomCtx, f: Floor): boolean {
  const poly = ctx.room.polygon;
  const env = ctx.env;
  if (!env.floor || !currentItems || poly.length < 3) return false;
  const mine = currentItems.filter((it) => it.roomId === ctx.room.id);
  const avoid = mine.filter((it) => it.kind === 'kitchen' || it.kind === 'dining').map((it) => {
    const dm = furnitureDims(it);
    const r = it.rot / DEG;
    const vm = dm.v0 + dm.d / 2;
    return { x: it.x - Math.sin(r) * vm * 1000, y: it.y + Math.cos(r) * vm * 1000 };
  });
  const rugs = mine.filter((it) => it.kind === 'rug').map((it) => {
    const dm = furnitureDims(it);
    const r = it.rot / DEG;
    const vm = dm.v0 + dm.d / 2;
    return { x: it.x - Math.sin(r) * vm * 1000, y: it.y + Math.cos(r) * vm * 1000 };
  });
  const tables = mine.filter((it) => it.kind === 'coffeeTable').map((it) => {
    const r = it.rot / DEG;
    return { x: it.x - Math.sin(r) * 250, y: it.y + Math.cos(r) * 250 };
  });
  const plants = (f.planItems ?? []).filter((it) => it.kind === 'plant' && it.roomId === ctx.room.id);
  type Cand = { px: number; py: number; ax: number; ay: number; nx: number; ny: number; d: number; score: number; fixed: boolean };
  const cands: Cand[] = [];
  const SOFA_W = 2.1;
  /** テレビの位置 P（壁の面）・壁沿いの向き a・室内への向き n から、ソファの置ける距離を試す */
  const tryAt = (px: number, py: number, ax: number, ay: number, nx: number, ny: number, fixed: boolean) => {
    // 向かいの壁までの距離
    let dist = 0;
    while (dist < 8000 && pointInPolygon({ x: px + nx * (dist + 100), y: py + ny * (dist + 100) }, poly)) dist += 100;
    // 幅 2.5〜2.7m の部屋は、ソファを向かいの壁に付ける（テレビまで 1.4〜1.6m）。それより狭い部屋には置かない
    if (dist < (off('LIVING_NARROW') ? 2900 : 2300)) return;
    const ds = dist <= 4400 ? [dist - 900 - 100, 2800] : [3000, 2700, 3300, 2400];
    for (const d of ds) {
      if (d < (dist < 2900 ? 1300 : 1900) || d + 900 > dist) continue;
      // ソファ（背が d + 900、テレビを向く）
      const sx = px + nx * (d + 900), sy = py + ny * (d + 900);
      const srot = Math.round(Math.atan2(-ay, -ax) * DEG);
      const sofaIt: FurnitureItem = { id: '?', kind: 'sofa', x: Math.round(sx), y: Math.round(sy), rot: srot, roomId: ctx.room.id, w: SOFA_W };
      const fr = faultsAt(sofaIt, env);
      if (fr && !faultsOk(fr)) continue;
      // ソファの前（テレビまで）に家具・階段が無い
      if (!rectFree(ctx, px + nx * 450, py + ny * 450, Math.round(Math.atan2(ay, ax) * DEG), 1.2, (d - 450) / 1000 - 0.05, false, 'coffeeTable')) continue;
      // ソファの脇のどちらかを通れる（600）。壁に付けたソファは背の後ろが要らない
      const side = (sg: number) => rectFree(ctx, sx - ax * sg * (SOFA_W * 500 + 320), sy - ay * sg * (SOFA_W * 500 + 320), srot, 0.6, 0.9, false);
      if (!side(1) && !side(-1)) continue;
      const far = avoid.length ? Math.min(...avoid.map((k) => Math.hypot(k.x - (sx - nx * 450), k.y - (sy - ny * 450)))) / 1000 : 3;
      const backed = d + 900 + 200 >= dist;
      // 図面にラグが描いてあれば、その上（ソファの前）に来る置き方を先に
      const onRug = rugs.length ? Math.max(0, 2 - Math.min(...rugs.map((k) => Math.hypot(k.x - (sx - nx * 1500), k.y - (sy - ny * 1500)))) / 1000) : 0;
      // 図面のローテーブルがあれば、それがソファの正面（0.3〜1.6m 先・左右 0.8m 以内）に来る置き方を先に
      let tableOff = 0;
      if (tables.length) {
        const fronts = tables
          .map((k) => ({ u: Math.abs((k.x - sx) * ax + (k.y - sy) * ay), v: (sx - k.x) * nx + (sy - k.y) * ny - 900 }))
          .filter((k) => k.u <= 800 && k.v >= 300 && k.v <= 1600);
        if (!fronts.length) continue;
        tableOff = Math.min(...fronts.map((k) => k.u)) / 300;
      }
      cands.push({ px, py, ax, ay, nx, ny, d, fixed, score: Math.min(far, 4.5) + (backed ? 0.4 : 0) - Math.abs(d - 3000) / 2500 + onRug * 2 - tableOff });
      break;
    }
  };
  const planTv = mine.find((it) => it.kind === 'tv' || (it.kind === 'builtin' && it.variant === 'floatTv'));
  if (planTv) {
    const r = planTv.rot / DEG;
    tryAt(planTv.x, planTv.y, Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), true);
  } else {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 2000) continue;
      const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
      if (Math.abs(ux) > 0.02 && Math.abs(uy) > 0.02) continue;
      let ax = ux, ay = uy;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (!pointInPolygon({ x: mid.x - uy * 150, y: mid.y + ux * 150 }, poly)) {
        ax = -ux;
        ay = -uy;
      }
      const nx = -ay, ny = ax;
      // 天井までの壁のある区間と、開口（窓・戸）の区間（辺の上の位置 mm）
      const cover: [number, number][] = [];
      const blocked: [number, number][] = [];
      const tOf = (p: Vec2) => (p.x - a.x) * ux + (p.y - a.y) * uy;
      for (const w of f.walls) {
        const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
        if (Math.abs(((w.b.x - w.a.x) * uy - (w.b.y - w.a.y) * ux) / wl) > 0.05) continue;
        if (Math.abs((w.a.x - a.x) * -uy + (w.a.y - a.y) * ux) > 300) continue;
        const wx = (w.b.x - w.a.x) / wl, wy = (w.b.y - w.a.y) / wl;
        for (const o of f.openings) {
          if (o.wallId !== w.id) continue;
          const t0 = tOf({ x: w.a.x + wx * o.t0, y: w.a.y + wy * o.t0 }), t1 = tOf({ x: w.a.x + wx * o.t1, y: w.a.y + wy * o.t1 });
          blocked.push([Math.min(t0, t1) - 100, Math.max(t0, t1) + 100]);
        }
        if (w.topMm != null && w.topMm < 1500 && !w.exterior) continue;
        const t0 = tOf(w.a), t1 = tOf(w.b);
        cover.push([Math.min(t0, t1), Math.max(t0, t1)]);
      }
      const walls = mergeIntervals(cover, 150).map(([s0, s1]) => [Math.max(0, s0), Math.min(L, s1)] as [number, number]).filter(([s0, s1]) => s1 - s0 >= 2000);
      for (const seg of walls)
        for (const [t0, t1] of subtractIntervals(seg, mergeIntervals(blocked, 0))) {
          if (t1 - t0 < 2000) continue;
          for (let t = t0 + 1000; t <= t1 - 1000 + 1; t += 250) {
            const px = a.x + ux * t + nx * 80, py = a.y + uy * t + ny * 80;
            const tvIt: FurnitureItem = { id: '?', kind: 'tv', x: Math.round(px), y: Math.round(py), rot: Math.round(Math.atan2(ay, ax) * DEG), roomId: ctx.room.id, w: 1.8 };
            const tr = faultsAt(tvIt, env);
            if (tr && !faultsOk(tr)) continue;
            // 図面の植物の記号のある所にはテレビを付けない（枝ものが画面の前に立つ）
            if (plants.some((k) => Math.abs((k.x - px) * ux + (k.y - py) * uy) < 1150 && Math.abs((k.x - px) * nx + (k.y - py) * ny) < 800)) continue;
            tryAt(px, py, ax, ay, nx, ny, false);
          }
        }
    }
  }
  cands.sort((p, q) => q.score - p.score);
  for (const c of cands.slice(0, 6)) {
    const s0 = snapOf(env);
    const seq0 = itemSeq;
    const tf = new Frame(ctx.mb, V(c.px * MM, ctx.y, c.py * MM), V(c.ax, 0, c.ay), V(c.nx, 0, c.ny));
    const back = new Frame(ctx.mb, tf.point(0, (c.d + 900) * MM, 0), tf.along.clone().negate(), tf.inward.clone().negate());
    if ((c.fixed || place('tv', tf, 0, 0, env, { w: 1.8 })) && place('sofa', back, 0, 0, env, { w: SOFA_W })) {
      // ローテーブルは、ソファの正面 0.75m 先（テレビまで 1.2m 以上あるとき）
      if (c.d >= 2400 && !tables.length) place('coffeeTable', back, 0, 1.65, env);
      ctx.lights.push({ pos: tf.point(0, (c.d * MM) / 2, env.ceilingY - 0.02), kind: 'ceiling', roomId: ctx.room.id });
      return true;
    }
    restoreTo(env, s0);
    itemSeq = seq0;
  }
  return false;
}

function layoutLDKMain(ctx: RoomCtx, model: BuildingModel, f: Floor) {
  const { R } = ctx;
  const W = R.maxX - R.minX;
  const D = R.maxZ - R.minZ;
  const ceilingY = f.ceilingHeight * MM;
  const winSide = (Object.entries(ctx.windows) as [Side, number][]).sort((a, b) => b[1] - a[1])[0][0];
  const longX = W >= D;
  const winParallelLong = (winSide === 'n' || winSide === 's') === longX;
  // 水回り（家事動線: 洗面 > 浴室 > トイレ）に近い側にキッチン
  const cx0 = (R.minX + R.maxX) / 2;
  const cz0 = (R.minZ + R.maxZ) / 2;
  const wetRooms = ['washroom', 'bath', 'toilet']
    .map((t) => f.rooms.filter((r) => r.type === t))
    .find((l) => l.length) ?? [];
  const wetC = wetRooms.length
    ? wetRooms
        .map((r) => ({ x: r.labelPos.x * MM, y: r.labelPos.y * MM }))
        .sort((a, b) => Math.hypot(a.x - cx0, a.y - cz0) - Math.hypot(b.x - cx0, b.y - cz0))[0]
    : null;
  // 並べる方向（K→D→L）
  let kSide: Side;
  if (winParallelLong) {
    if (longX) kSide = wetC && wetC.x > (R.minX + R.maxX) / 2 ? 'e' : 'w';
    else kSide = wetC && wetC.y > (R.minZ + R.maxZ) / 2 ? 's' : 'n';
  } else {
    kSide = opposite[winSide];
  }
  if (ctx.planKitchen) kSide = planKitchenSide(ctx, ctx.planKitchen);
  const total = kSide === 'e' || kSide === 'w' ? W : D;
  const kDepth = total >= 6.5 ? 2.5 : 2.3;
  const dDepth = total >= 6.5 ? 2.4 : 2.1;
  const { f: kf, len: klen } = sideFrame(ctx, kSide);
  // 図面にキッチン・ダイニングがあるときは、それらが矩形の中でどこまで占めているかを測って居間の余地を出す。
  // L 字の LDK では図面のキッチンが矩形の外（袖の部分）にあることが多く、以前は「K → D → L が矩形に収まらない」と
  // 判定して 29 帖の LDK にソファが無かった
  let livStartPlan: number | null = null;
  if (ctx.planKitchen || ctx.has.has('dining')) {
    let used = 0;
    for (const o of currentOcc ?? []) {
      const corners = [V(o.minX, 0, o.minZ), V(o.maxX, 0, o.minZ), V(o.minX, 0, o.maxZ), V(o.maxX, 0, o.maxZ)];
      const inAlong = corners.some((c) => Math.abs(c.clone().sub(kf.origin).dot(kf.along)) <= klen / 2 + 0.3);
      if (!inAlong) continue;
      for (const c of corners) used = Math.max(used, c.clone().sub(kf.origin).dot(kf.inward));
    }
    livStartPlan = Math.min(total, Math.max(0, used + 0.5));
  }
  const hasLiving = (livStartPlan != null ? total - livStartPlan : total - kDepth - dDepth) >= 2.4 && ctx.room.type !== 'dining' && ctx.room.type !== 'kitchen';
  // キッチン（I 型でも間口 1.8m・通路込みの奥行 2m）が収まらない区画は、読み違いの小部屋なので何も置かない
  // （以前は間口 0.8m の区画にも背面収納ごとキッチンを置き、冷蔵庫・トール収納が壁を突き抜けていた）
  if (!ctx.planKitchen && (klen < 1.8 || total < 2.0)) return;
  // 居間・食堂だけの部屋（プレイルーム・セカンドリビングなど）は、家にキッチン・LDK が別にあればキッチンを置かない
  // （DK = 食堂とキッチンの部屋も、キッチンのある部屋に数える）
  const isDK = (r: Room) => r.type === 'dining' && /K|キッチン|台所/i.test(r.name.normalize('NFKC'));
  const kitchenElsewhere = ctx.room.type !== 'ldk' && ctx.room.type !== 'kitchen' && model.floors.some((fl) => fl.rooms.some((r) => r !== ctx.room && (r.type === 'ldk' || r.type === 'kitchen' || isDK(r))));
  if (!ctx.has.has('kitchen') && !kitchenElsewhere) {
    // キッチンの壁に戸（通り口）があれば、戸に掛からない一番長い区間に収める（2.4m 以上あるとき）。
    // 以前は壁の端から端まで置き、隣の部屋からの引戸の前をキッチンがふさいでいた（第 4 部 種類 10）
    let ku = 0;
    let kl = klen;
    const doors = off('KITCHEN_DOOR') ? [] : (ctx.doors?.[kSide] ?? []);
    if (doors.length) {
      const free = subtractIntervals([-klen / 2, klen / 2], mergeIntervals(doors.map(([p, q]) => [p - 0.1, q + 0.1] as [number, number]), 0)).sort((p, q) => q[1] - q[0] - (p[1] - p[0]))[0];
      if (free && free[1] - free[0] >= 2.4) {
        ku = (free[0] + free[1]) / 2;
        kl = free[1] - free[0];
      }
    }
    place('kitchen', kf, ku, 0, ctx.env, { len: +kl.toFixed(2) });
  }
  // ダイニング（LDK のリビング側の区画には、キッチン側に食卓があるので置かない）
  // 居間だけの部屋（リビング・セカンドリビング・多目的室）も、家に LDK・DK があれば食卓は置かない: 食卓と椅子 4 脚が、
  // 用途の違う 6 帖の部屋ごとに並んでいた（第 4 部 種類 10）。居間の家具は layoutLivingFree が置く
  const diningElsewhere =
    ctx.room.type === 'living' &&
    ((/リビング側/.test(ctx.room.name) && f.rooms.some((r) => r !== ctx.room && r.type === 'ldk')) ||
      (!off('SECOND_LIVING') && model.floors.some((fl) => fl.rooms.some((r) => r !== ctx.room && (r.type === 'ldk' || r.type === 'dining')))));
  // 四角い食卓は、対面のキッチンの端に一直線（入らなければ直交）でつなぐ。丸い食卓は離して置く（STYLE 8 章）
  let joinedFar: number | null = null;
  if (!ctx.has.has('dining') && !diningElsewhere) {
    const kit = ctx.planKitchen ?? currentItems?.find((it) => it.kind === 'kitchen' && it.roomId === ctx.room.id);
    const squareTable = vocab.table !== 'round';
    const j = squareTable && kit && !(globalThis as { __NO_DINING_JOIN?: boolean }).__NO_DINING_JOIN ? joinDining(ctx, f, kit, kf, hasLiving ? total - 2.4 - 0.8 : total) : null;
    if (j) joinedFar = j.far;
    else {
      // 離して置く。キッチンの無い浅い部屋（奥行 4.3m 未満の居間・食堂）では、食卓が奥の壁の向こう（隣の部屋）へ出ないよう手前に寄せる
      const dv = kit ? kDepth + dDepth / 2 : Math.min(kDepth + dDepth / 2, Math.max(1.0, total - 1.0));
      const s0 = snapOf(ctx.env);
      const seq0 = itemSeq;
      place('dining', kf, 0, dv, ctx.env);
      // 収まる所を探して 3m まで動くので、図面のソファの背と壁の間に椅子ごと押し込むことがあった（椅子を引けない）。
      // 椅子の出（450）と引く余地（300）が図面のソファに掛かるなら取り消す。置き直す根拠が無いので食卓なし（第 4 部 種類 10）
      const dn = currentItems?.[currentItems.length - 1];
      if (!off('DINING_SOFA_GAP') && dn?.kind === 'dining' && currentItems!.length > s0.items) {
        const box = (it: FurnitureItem, pad: number) => {
          const dm = furnitureDims(it);
          const r = it.rot / DEG;
          const ax = Math.cos(r), ay = Math.sin(r), ix = -Math.sin(r), iy = Math.cos(r);
          const pts = [[-dm.w / 2, dm.v0 - pad], [dm.w / 2, dm.v0 - pad], [dm.w / 2, dm.v0 + dm.d + pad], [-dm.w / 2, dm.v0 + dm.d + pad]].map(([u, v]) => [it.x + (ax * u + ix * v) * 1000, it.y + (ay * u + iy * v) * 1000]);
          return { x0: Math.min(...pts.map((q) => q[0])), x1: Math.max(...pts.map((q) => q[0])), y0: Math.min(...pts.map((q) => q[1])), y1: Math.max(...pts.map((q) => q[1])) };
        };
        const a = box(dn, 0.3);
        const hit = (ctx.planSofas ?? []).some((sf) => {
          const b = box(sf, 0);
          return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 50 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 50;
        });
        if (hit) {
          restoreTo(ctx.env, s0);
          itemSeq = seq0;
        }
      }
    }
  }
  if (joinedFar != null) livStartPlan = Math.max(livStartPlan ?? 0, joinedFar + 0.8);
  if (!hasLiving) return;
  // 図面にソファがあればリビングの配置はそのまま。周りにラグ・ローテーブル・観葉植物・テレビ台を補って生活感を出す
  if (ctx.has.has('sofa')) {
    dressLiving(ctx);
    ctx.lights.push({ pos: kf.point(0, kDepth + dDepth + (total - kDepth - dDepth) / 2, ceilingY - 0.02), kind: 'ceiling', roomId: ctx.room.id });
    return;
  }
  // リビング: 反対側の壁 or 窓のない長辺
  const livStart = livStartPlan ?? kDepth + dDepth;
  const livDepth = total - livStart;
  const endSide = opposite[kSide];
  const { f: ef, len: elen } = sideFrame(ctx, endSide);
  const tvU = findSpot(ctx, endSide, 2.0, elen, 0);
  // ソファが置けなかったら、テレビとローテーブルだけを残さない（置く前に戻して、layoutLivingFree が別の壁を探す）
  const s0 = snapOf(ctx.env);
  const seq0 = itemSeq;
  const undo = () => {
    if (off('LIVING_FREE')) return;
    restoreTo(ctx.env, s0);
    itemSeq = seq0;
  };
  if (tvU != null && livDepth >= 3.2) {
    place('tv', ef, tvU, 0.02, ctx.env, { w: 1.8 });
    const sofaV = Math.min(livDepth - 1.0, 3.0);
    // ラグは敷かない（御社のご提案パースは、記載のある 10 邸で 0。床の素材を 1 枚の面で見せる。STYLE 8 章「物を減らす」）。
    // 「家具」の道具からは置ける
    place('coffeeTable', ef, tvU, 1.2, ctx.env);
    // ソファは TV を向く（反対向きのフレーム）
    const back = new Frame(ctx.mb, ef.point(tvU, sofaV + 0.9, 0), ef.along.clone().negate(), ef.inward.clone().negate());
    if (!place('sofa', back, 0, 0, ctx.env, { w: 2.1 })) return undo();
    placePot(ef, -elen / 2 + 0.35, 0.35, ctx.env, 1.0);
    // ラウンジチェアは自動では置かない（御社の提案パースのリビングは、低いソファとローテーブルだけ。黒い革のチェアが
    // 手前に大きく写っていた）。「家具」の道具からは置ける
    ctx.lights.push({ pos: ef.point(tvU, livDepth / 2, ceilingY - 0.02), kind: 'ceiling', roomId: ctx.room.id });
    return;
  }
  // 窓のない長辺に TV を置き、ソファは向かい（窓側）
  const sides: Side[] = kSide === 'e' || kSide === 'w' ? ['n', 's'] : ['w', 'e'];
  sides.sort((a, b) => ctx.windows[a] - ctx.windows[b]);
  // リビング域の中心（辺ごとの u 座標）
  const kfCenterToLiv = kf.point(0, livStart + livDepth / 2, 0);
  const uLivOf = (sd: Side) => {
    const fr = sideFrame(ctx, sd).f;
    return kfCenterToLiv.clone().sub(fr.origin).dot(fr.along);
  };
  // 空きのある辺を先に選ぶ（窓の少ない辺が腰壁・開口でふさがっていれば、向かいの辺へ）
  const spotOf = (sd: Side) => findSpot(ctx, sd, 1.9, sideFrame(ctx, sd).len, uLivOf(sd));
  const tvSide = sides.find((sd) => spotOf(sd) != null) ?? sides[0];
  const { f: tf } = sideFrame(ctx, tvSide);
  const uLiv = uLivOf(tvSide);
  const tvU2 = spotOf(tvSide) ?? uLiv;
  // 腰壁・手すり壁には壁掛けのテレビを付けない（壁の上にはみ出して宙に浮く）
  if (!onLowWall(ctx, tvSide, tvU2 - 0.9, tvU2 + 0.9)) place('tv', tf, tvU2, 0.02, ctx.env, { w: 1.8 });
  const across = tvSide === 'n' || tvSide === 's' ? D : W;
  const sofaV = Math.min(across - 1.0, 2.8);
  place('coffeeTable', tf, tvU2, 1.25, ctx.env);
  const back = new Frame(ctx.mb, tf.point(tvU2, sofaV + 0.9, 0), tf.along.clone().negate(), tf.inward.clone().negate());
  if (!place('sofa', back, 0, 0, ctx.env, { w: 2.1 })) return undo();
  ctx.lights.push({ pos: tf.point(tvU2, across / 2, ceilingY - 0.02), kind: 'ceiling', roomId: ctx.room.id });
  void model;
}

/**
 * 図面のキッチンが付く壁（部屋の内側の矩形の辺）。キッチンの向きから決めるが、向きの示す辺よりキッチンの外形の中心が
 * 反対の辺にずっと近ければ（記号の向きが 180° 逆に読めている）、近い方の辺にする。
 * 以前は向きだけで決め、西の壁のキッチンを東の壁と見て「居間の余地なし」とし、25 帖の LDK にソファが無かった（第 4 部 種類 10）
 */
function planKitchenSide(ctx: RoomCtx, kit: FurnitureItem): Side {
  const byRot = sideOfRot(kit.rot);
  if (off('KITCHEN_SIDE_NEAR')) return byRot;
  const { R } = ctx;
  const { w, d, v0 } = furnitureDims(kit);
  const r = kit.rot / DEG;
  const vm = v0 + d / 2;
  const cx = kit.x * MM - Math.sin(r) * vm;
  const cz = kit.y * MM + Math.cos(r) * vm;
  void w;
  const dist: Record<Side, number> = { n: Math.abs(cz - R.minZ), s: Math.abs(R.maxZ - cz), w: Math.abs(cx - R.minX), e: Math.abs(R.maxX - cx) };
  const opp = opposite[byRot];
  return dist[opp] + 1.0 < dist[byRot] ? opp : byRot;
}

/** 対面のカウンター（アイランド・ペニンシュラ・Ⅱ型のシンク台）の天板の範囲。キッチンの局所座標（u = 壁沿い、v = 壁から室内へ） */
export interface CounterRect {
  type: 'peninsula' | 'island' | 'two';
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** シンクのある側（u の向き） */
  sinkSign: 1 | -1;
}

/** キッチンの間口の呼称（2,290・2,440・2,590） */
const kitchenWidth = (avail: number) => (avail >= 2.65 ? 2.59 : avail >= 2.5 ? 2.44 : 2.29);

/** 手でキッチンの型・長さを変えたら、図面どおりの寸法（drawnLen ほか）を外して製品の寸法に戻す */
export function clearDrawnKitchen(it: FurnitureItem): void {
  delete it.drawnLen;
  delete it.backLen;
  delete it.backOff;
  delete it.stoveOff;
}

/** 壁付け I 型を図面の長さで作るときの間口（1.65〜3.6m）。図面の長さが無ければ null（製品の間口） */
const drawnWallWidth = (it: Pick<FurnitureItem, 'kitchenType' | 'drawnLen'>): number | null =>
  it.kitchenType === 'wall' && it.drawnLen && it.drawnLen <= 3.6 && !off('DRAWN_KITCHEN') ? Math.max(1.5, Math.min(3.6, it.drawnLen)) : null;

/** 図面の長さの壁付け I 型の割り（シンク・加熱機器と、余りの引出し）。sizing() と同じ形の値 */
const drawnSizing = (W: number, stoveSign: number) => {
  const stoveW = W >= 2.0 ? 1.05 : W >= 1.5 ? 0.75 : 0.6;
  const dishW = W >= 2.29 ? 0.45 : 0;
  const sinkW = Math.min(1.05, Math.max(0.6, W - stoveW - dishW));
  const extra = Math.max(0, W - stoveW - dishW - sinkW);
  const secs = [...(extra > 0.05 ? [{ w: extra, rows: 3 }] : []), { w: sinkW, rows: 2 }, ...(dishW ? [{ w: dishW, rows: 1 }] : []), { w: stoveW, rows: 3 }];
  return { W, secs: stoveSign > 0 ? secs : secs.slice().reverse(), sinkU: stoveSign * -(W / 2 - extra - sinkW / 2), stoveU: stoveSign * (W / 2 - Math.max(stoveW / 2, 0.36)) };
};

/** 図面どおりのⅡ型（壁側の列の長さ・ずれ、コンロの位置、対面の台の長さ）。図面の値が無ければ null */
const twoDrawn = (it: Pick<FurnitureItem, 'kitchenType' | 'drawnLen' | 'backLen' | 'backOff' | 'stoveOff'>): { backLen: number; backOff: number; stoveU: number; islandLen: number } | null => {
  if (it.kitchenType !== 'two' || !it.backLen || off('DRAWN_KITCHEN')) return null;
  const backLen = Math.max(1.2, Math.min(6, it.backLen));
  const backOff = it.backOff ?? 0;
  const half = backLen / 2 - 0.45;
  const stoveU = Math.max(backOff - half, Math.min(backOff + half, it.stoveOff ?? backOff));
  return { backLen, backOff, stoveU, islandLen: Math.max(1.2, Math.min(3.6, it.drawnLen ?? 1.84)) };
};

/** 対面のカウンターの芯までの距離（壁から）。kitchen() と同じ式 */
const counterCenterV = (type: 'peninsula' | 'island' | 'two', d?: number) => (d ? Math.max(1.3, Math.min(2.6, d)) : type === 'two' ? 0.65 + 1.0 + 0.325 : 0.45 + 1.0 + 0.325);

/** Ⅱ型: 加熱機器キャビネット・シンクキャビネットの中心（u） */
const twoCenterU = (len: number, stoveSign: number) => stoveSign * (Math.min(len - 0.3, 3.4) / 2 - 0.92);

/** 対面のカウンターの天板の範囲（壁付け・L 型は対面のカウンターが無いので null）。kitchen() の形と同じ寸法 */
export function counterOf(it: Pick<FurnitureItem, 'kitchenType' | 'stoveSide' | 'len' | 'd' | 'drawnLen' | 'backLen' | 'backOff' | 'stoveOff'>): CounterRect | null {
  const type = it.kitchenType ?? 'peninsula';
  if (type !== 'peninsula' && type !== 'island' && type !== 'two') return null;
  const stoveSign = (it.stoveSide ?? 'right') === 'right' ? 1 : -1;
  const len = it.len ?? 3;
  const cv = counterCenterV(type, it.d);
  const sinkSign = (stoveSign > 0 ? -1 : 1) as 1 | -1;
  const tw = twoDrawn(it);
  if (tw) return { type: 'two', u0: -tw.islandLen / 2, u1: tw.islandLen / 2, v0: cv - 0.325 + 0.05, v1: cv - 0.325 + 0.05 + 0.75, sinkSign };
  if (type === 'two') {
    const su = twoCenterU(len, stoveSign);
    return { type, u0: su - 0.92, u1: su + 0.92, v0: cv - 0.325 + 0.05, v1: cv - 0.325 + 0.05 + 0.75, sinkSign };
  }
  const W = kitchenWidth(Math.min(len - 0.4, 3.0));
  if (type === 'island') return { type, u0: -W / 2, u1: W / 2, v0: cv - 0.325 + 0.15, v1: cv - 0.325 + 0.15 + 0.95, sinkSign };
  return { type, u0: -W / 2, u1: W / 2, v0: cv - 0.325 - 0.01, v1: cv + 0.325 + 0.085 + 0.01, sinkSign };
}

type XZRect = { minX: number; maxX: number; minZ: number; maxZ: number };

/** 局所座標の矩形（u0〜u1 × v0〜v1）を、軸に平行な世界座標の矩形に */
function frameRect(fr: Frame, u0: number, u1: number, v0: number, v1: number): XZRect {
  const a = fr.point(u0, v0, 0);
  const b = fr.point(u1, v1, 0);
  return { minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minZ: Math.min(a.z, b.z), maxZ: Math.max(a.z, b.z) };
}

/** その矩形が、部屋の中で空いているか（部屋の外形の内側・置いた家具・壁・階段と重ならない） */
function clearRect(ctx: RoomCtx, f: Floor, r: XZRect): boolean {
  const e = 0.01;
  for (const tx of [0, 0.5, 1])
    for (const tz of [0, 0.5, 1]) {
      const x = r.minX + e + (r.maxX - r.minX - 2 * e) * tx;
      const z = r.minZ + e + (r.maxZ - r.minZ - 2 * e) * tz;
      if (!pointInPolygon({ x: x / MM, y: z / MM }, ctx.room.polygon)) return false;
    }
  if ((currentOcc ?? []).some((o) => o.minX < r.maxX - e && o.maxX > r.minX + e && o.minZ < r.maxZ - e && o.maxZ > r.minZ + e)) return false;
  if (f.stairs.some((st) => st.minX * MM < r.maxX - e && st.maxX * MM > r.minX + e && st.minY * MM < r.maxZ - e && st.maxY * MM > r.minZ + e)) return false;
  if (ctx.env.walls?.length && wallIntrusion([{ ...r, maxY: 1 }], ctx.env.walls).pen > WALL_TOL) return false;
  return true;
}

/** 食卓のまわりに要る通路の幅（m） */
const DINING_PASS = 0.9;

/**
 * 四角い食卓を、対面のキッチンのカウンターにつないで置く（御社のご提案: 四角はアイランド・ペニンシュラの端に一直線、
 * または直交でつなぐ。天板はキッチンより 130 低い。STYLE 8 章）。
 * 試す順: ① カウンターの開いた端に一直線（シンク側から） → ② カウンターのダイニング側の面に直交（開いた端に寄せた L → 中央の T → 反対の端）。
 * どれも、食卓と椅子が部屋の中に収まり、まわりの通路（先端と片側に 900、もう片側に 600。一直線のときはキッチンへの出入り）が
 * 取れるときだけ。取れなければ null（呼び出し側が、今までどおり離して置く）。
 * maxFar = 食卓と椅子が、キッチンの壁からどこまで出てよいか（居間の広さを残す）。戻り値の far = 実際に出た距離
 */
function joinDining(ctx: RoomCtx, f: Floor, kit: FurnitureItem, kf: Frame, maxFar: number): { far: number } | null {
  const c = counterOf(kit);
  // 斜めに置いたキッチンにはつながない（空きの確かめが軸に平行な矩形なので）
  if (!c || Math.abs(kit.rot / 90 - Math.round(kit.rot / 90)) > 0.02) return null;
  const r = (Math.round(kit.rot / 90) * 90) / DEG;
  const K = new Frame(ctx.mb, V(kit.x * MM, ctx.env.y, kit.y * MM), V(Math.round(Math.cos(r)), 0, Math.round(Math.sin(r))), V(-Math.round(Math.sin(r)), 0, Math.round(Math.cos(r))));
  const tw = 1.8;
  const td = 0.9;
  const CH = 0.45; // 椅子の出（天板の縁から、引いた椅子の背まで）
  const GAP = 0.005;
  const clear = (u0: number, u1: number, v0: number, v1: number) => clearRect(ctx, f, frameRect(K, Math.min(u0, u1), Math.max(u0, u1), Math.min(v0, v1), Math.max(v0, v1)));
  const farOf = (u0: number, u1: number, v0: number, v1: number) => {
    const rr = frameRect(K, Math.min(u0, u1), Math.max(u0, u1), Math.min(v0, v1), Math.max(v0, v1));
    return Math.max(...[V(rr.minX, 0, rr.minZ), V(rr.maxX, 0, rr.maxZ), V(rr.minX, 0, rr.maxZ), V(rr.maxX, 0, rr.minZ)].map((p) => p.sub(kf.origin).setY(0).dot(kf.inward)));
  };
  const vc = (c.v0 + c.v1) / 2;
  // ① 一直線: カウンターの端から、同じ芯で伸ばす。ペニンシュラは壁側（加熱機器側）の端を除く
  const ends: (1 | -1)[] = c.type === 'peninsula' ? [c.sinkSign] : [c.sinkSign, -c.sinkSign as 1 | -1];
  for (const sg of ends) {
    const e0 = sg > 0 ? c.u1 : c.u0; // つなぐ端
    const e1 = e0 + sg * (GAP + tw); // 食卓の先端
    const other = sg > 0 ? c.u0 : c.u1;
    // 食卓と両側の椅子
    if (!clear(e0 + sg * GAP, e1, vc - td / 2 - CH, vc + td / 2 + CH)) continue;
    if (farOf(e0, e1, vc - td / 2 - CH, vc + td / 2 + CH) > maxFar) continue;
    // 通路: 先端の先と、ダイニング側（キッチンの壁の反対側）の椅子の後ろ
    if (!clear(e1, e1 + sg * DINING_PASS, vc - td / 2, vc + td / 2)) continue;
    if (!clear(e0 + sg * GAP, e1, vc + td / 2 + CH, vc + td / 2 + CH + DINING_PASS)) continue;
    // キッチンへの出入り: カウンターの反対の端が空いている（750）か、キッチン側の椅子の後ろを通れる（600）
    const viaOther = clear(other, other - sg * 0.75, c.v0, c.v1);
    const viaBack = clear(e0 + sg * GAP, e1 + sg * 0.6, vc - td / 2 - CH - 0.6, vc - td / 2 - CH);
    if (!viaOther && !viaBack) continue;
    const along = K.along.clone().multiplyScalar(sg);
    const tf = new Frame(ctx.mb, K.point(e0 + sg * (GAP + tw / 2), vc, 0), along, K.inward.clone().multiplyScalar(sg));
    tf.origin.y = ctx.env.y;
    place('dining', tf, 0, 0, ctx.env, { w: tw });
    return { far: farOf(e0, e1, vc - td / 2 - CH, vc + td / 2 + CH) };
  }
  // ② 直交: 食卓の短い辺を、カウンターのダイニング側の面に当てる。アイランドはその面にカウンター席があるので試さない
  if (c.type === 'island') return null;
  const open = c.sinkSign;
  const eo = open > 0 ? c.u1 : c.u0;
  const ec = open > 0 ? c.u0 : c.u1;
  const us = [eo - open * (td / 2), (c.u0 + c.u1) / 2, ec + open * (td / 2)];
  const v0 = c.v1 + GAP;
  const v1 = v0 + tw;
  for (const uc of us) {
    if (!clear(uc - td / 2 - CH, uc + td / 2 + CH, v0, v1)) continue;
    if (farOf(uc - td / 2, uc + td / 2, v0, v1) > maxFar) continue;
    // 通路: 先端の先に 900、両脇は片側 900・もう片側 600
    if (!clear(uc - td / 2, uc + td / 2, v1, v1 + DINING_PASS)) continue;
    const side = (sg: number, wdt: number) => clear(uc + sg * (td / 2 + CH), uc + sg * (td / 2 + CH + wdt), v0, v1);
    if (!((side(1, DINING_PASS) && side(-1, 0.6)) || (side(-1, DINING_PASS) && side(1, 0.6)))) continue;
    // 食卓の長手 = キッチンの奥行の向き
    const tf = new Frame(ctx.mb, K.point(uc, v0 + tw / 2, 0), K.inward.clone(), K.along.clone().negate());
    tf.origin.y = ctx.env.y;
    place('dining', tf, 0, 0, ctx.env, { w: tw });
    return { far: farOf(uc - td / 2, uc + td / 2, v0, v1) };
  }
  return null;
}

/** 図面どおりに置いたソファの周りを整える: ローテーブル・大きい鉢（1 邸に 1 つ）、向かいの壁にテレビ台。ラグは敷かない */
function dressLiving(ctx: RoomCtx) {
  const sofas = ctx.planSofas ?? [];
  if (!sofas.length) return;
  const { R } = ctx;
  const s = [...sofas].sort((a, b) => (b.w ?? 2.1) - (a.w ?? 2.1))[0];
  const w = s.w ?? 2.1;
  const r = s.rot / DEG;
  const fr = new Frame(ctx.mb, V(s.x * MM, ctx.y, s.y * MM), V(Math.cos(r), 0, Math.sin(r)), V(-Math.sin(r), 0, Math.cos(r)));
  // ソファの正面（v = 0.9）から部屋の内側の矩形の縁までの距離
  const front = fr.point(0, 0.9, 0);
  const dir = fr.inward;
  const hit = (lim: number, p: number, d: number) => (Math.abs(d) < 1e-6 ? Infinity : (lim - p) / d);
  const depth = Math.min(...[hit(R.maxX, front.x, dir.x), hit(R.minX, front.x, dir.x), hit(R.maxZ, front.z, dir.z), hit(R.minZ, front.z, dir.z)].filter((t) => t > 0));
  // 置き場所が空いているか（部屋の矩形の内側で、置いた家具と重ならない）。ラグは除く
  const free = (u: number, v: number, fw: number, fd: number) => {
    const c = fr.point(u, v, 0);
    const ex = Math.abs(fr.along.x) * fw / 2 + Math.abs(fr.inward.x) * fd / 2;
    const ez = Math.abs(fr.along.z) * fw / 2 + Math.abs(fr.inward.z) * fd / 2;
    if (c.x - ex < R.minX || c.x + ex > R.maxX || c.z - ez < R.minZ || c.z + ez > R.maxZ) return false;
    return !(currentOcc ?? []).some((o) => o.minX < c.x + ex && o.maxX > c.x - ex && o.minZ < c.z + ez && o.maxZ > c.z - ez);
  };
  // ローテーブル: 正面 0.75m 先
  if (!ctx.has.has('coffeeTable') && depth >= 2.0 && free(0, 1.65, 1.0, 1.0)) place('coffeeTable', fr, 0, 1.65, ctx.env);
  // 大きい鉢: ソファの脇（空いている側）に 1 つ。家のどこかにもう置いてあれば置かない
  if (!ctx.has.has('plant')) {
    for (const side of [1, -1]) {
      const u = side * (w / 2 + 0.55);
      if (free(u, 0.35, 0.7, 0.7)) {
        placePot(fr, u, 0.35, ctx.env, 1.0);
        break;
      }
    }
  }
  // テレビ台: ソファが向く壁（2.4〜5.5m 先）に、開口と家具を避けて
  if (!ctx.has.has('tv') && depth >= 2.4 - 0.9 && depth <= 5.5) {
    const tvSide = opposite[sideOfRot(s.rot)];
    const { f: tf, len: tlen } = sideFrame(ctx, tvSide);
    const u = fr.point(0, 0, 0).sub(tf.origin).dot(tf.along);
    if (Math.abs(u) < tlen / 2 - 1.0 && isFree(ctx, tvSide, u - 1.0, u + 1.0)) {
      const c = tf.point(u, 0.25, 0);
      const ex = Math.abs(tf.along.x) * 0.95 + Math.abs(tf.inward.x) * 0.25;
      const ez = Math.abs(tf.along.z) * 0.95 + Math.abs(tf.inward.z) * 0.25;
      if (!(currentOcc ?? []).some((o) => o.minX < c.x + ex && o.maxX > c.x - ex && o.minZ < c.z + ez && o.maxZ > c.z - ez)) place('tv', tf, u, 0.02, ctx.env, { w: 1.8 });
    }
  }
}

function bed(fr: Frame, u: number, v: number, w: number, twin: -1 | 0 | 1 = 0) {
  const L = 2.0;
  // 御社の建った家の寝室: 頭板なしの低いマットレス 7/7（事例ライブラリ）。台は奥に引いた低い箱（高さ 250）、その上に厚 200 のマットレス。
  // 以前は木の枠と高さ 900 の木の頭板で、白い部屋の中で木の板が目立っていた。__NO_WHITE_BEDROOM で元の形
  const low = !(globalThis as { __NO_WHITE_BEDROOM?: boolean }).__NO_WHITE_BEDROOM;
  if (low) {
    fr.box('f.fabric2', u, v + 0.04, w - 0.04, L - 0.06, 0.03, 0.22);
    fr.box('f.bedding', u, v + 0.02, w, L, 0.25, 0.2);
  } else {
    // 低い台のフレームとヘッドボード
    fr.box('f.wood', u, v, w + 0.06, L + 0.04, 0.08, 0.2);
    fr.box('f.wood', u, v - 0.04, w + 0.06, 0.05, 0.08, 0.82); // ヘッドボード
    // マットレス
    fr.box('f.bedding', u, v + 0.02, w, L, 0.28, 0.22);
  }
  const top = low ? 0.45 : 0.5;
  // 掛け布団: ふくらみのある厚い 1 枚が、両脇と足元へ垂れる。枕元は折り返して、裏の白が帯に見える
  // （以前は薄い板を載せた形で、板のように硬く見えていた）
  const d0 = 0.66;
  // 並んだ 2 台のくっついた側は、布を垂らさず、マットレスの縁で止める（2 台の布が重なって、1 枚の大きな布に見えていた）
  const over = (sg: -1 | 1, e: number) => (twin === sg ? -0.012 : e);
  const cover = (key: string, e: number, dv: number, d: number, y0: number, h: number, r: number) => fr.soft(key, u + (over(1, e) - over(-1, e)) / 2, dv, w + over(1, e) + over(-1, e), d, y0, h, r);
  cover('f.fabric2', 0.05, v + d0, L - d0 + 0.05, top - 0.02, 0.085, 0.04);
  for (const sg of [-1, 1] as const) if (twin !== sg) fr.soft('f.fabric2', u + sg * (w / 2 + 0.03), v + d0 + 0.02, 0.05, L - d0 + 0.02, top - 0.2, 0.25, 0.024);
  cover('f.fabric2', 0.05, v + L + 0.005, 0.05, top - 0.2, 0.25, 0.024);
  cover('f.bedding', 0.05, v + d0 - 0.03, 0.26, top + 0.035, 0.07, 0.034);
  // 足元に畳んだスロー（濃い色の布）を掛ける（写真の「生活感」。両脇へ少し垂れる）
  cover('f.fabric', 0.07, v + 1.38, 0.5, top + 0.062, 0.03, 0.014);
  for (const sg of [-1, 1] as const) if (twin !== sg) fr.soft('f.fabric', u + sg * (w / 2 + 0.065), v + 1.38, 0.03, 0.5, top - 0.13, 0.215, 0.014);
  // 枕: 奥に立て掛ける大きめの枕と、手前に寝かせる枕
  if (off('BED_PILLOW')) {
    const np = w > 1.2 ? 2 : 1;
    for (let i = 0; i < np; i++) {
      const pu = np === 2 ? u + (i === 0 ? -w / 4 : w / 4) : u;
      const pw = np === 2 ? w / 2 - 0.08 : Math.min(0.7, w - 0.2);
      fr.soft('f.bedding', pu, v + 0.03, pw, 0.16, top - 0.01, 0.36, 0.07);
      fr.soft('f.fabric2', pu, v + 0.2, pw - 0.06, 0.38, top - 0.005, 0.13, 0.06);
    }
    return;
  }
  // 1 台に 2 人分。2 台をくっつけて並べた寝室は 1 台に 1 人分（4 つの枕が一列に並んで、1 台の大きな台に見えていた）
  const np = w > 1.2 && !twin ? 2 : 1;
  const pw = Math.min(0.68, np === 2 ? w / 2 - 0.08 : w - 0.2);
  for (let i = 0; i < np; i++) {
    const pu = np === 2 ? u + (i === 0 ? -w / 4 : w / 4) : u;
    // 奥の枕は壁へもたせ掛け、手前の枕は寝かせる。まん中がふくらみ、縁へ薄くなる（以前は角の丸い箱で、白い板が立って見えた）
    fr.cushion('f.bedding', pu, v + 0.17, top + 0.18, pw, 0.13, 0.4, { stand: true, lean: 0.42, r: 0.05, crownTop: 0.035, crownBottom: 0.02, pinch: 0.02 });
    fr.cushion('f.fabric2', pu, v + 0.42, top + 0.065, pw - 0.06, 0.1, 0.36, { r: 0.045, crownTop: 0.035, crownSide: 0.004, pinch: 0.018 });
  }
}

/** くっついて並ぶもう 1 台のベッドがどちら側にあるか（同じ向き・頭の位置がそろい、すき間 0.3m まで）。無ければ 0 */
function twinSide(it: FurnitureItem): -1 | 0 | 1 {
  const a = (it.rot * Math.PI) / 180;
  if (off('BED_PILLOW')) return 0;
  for (const o of floorBeds) {
    if (o.id === it.id || o.kind !== 'bed' || o.roomId !== it.roomId || Math.abs((((o.rot - it.rot + 540) % 360) + 360) % 360 - 180) > 5) continue;
    const dx = (o.x - it.x) * MM;
    const dy = (o.y - it.y) * MM;
    const along = dx * Math.cos(a) + dy * Math.sin(a);
    if (Math.abs(-dx * Math.sin(a) + dy * Math.cos(a)) > 0.3) continue;
    if (Math.abs(along) > 0.3 && Math.abs(along) - ((it.w ?? 1.4) + (o.w ?? 1.4)) / 2 < 0.3) return along > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 寝室の収納（チェスト 1.2 × 0.45 × H750）: 木の箱に引き出し 3 段の目地と、細い取手。奥に引いた台輪で床から浮かせて見せる。
 * 以前は扉も目地も無い 1 つの箱（キッチンの収納の色）で、黒いテイストでは「黒い無地の箱」に見えていた（第 4 部 種類 10）
 */
function chest(fr: Frame, u: number, v: number) {
  if (off('FURN_LOOK')) {
    fr.box('f.cabinet', u, v, 1.2, 0.45, 0, 0.75);
    return;
  }
  fr.box('f.carcass', u, v + 0.04, 1.14, 0.37, 0, 0.06);
  fr.box('f.wood', u, v, 1.2, 0.45, 0.06, 0.69);
  for (let k = 1; k < 3; k++) fr.box('f.handle', u, v + 0.45, 1.16, 0.004, 0.06 + (0.69 / 3) * k - 0.002, 0.004);
  for (let k = 0; k < 3; k++) fr.box('f.handle', u, v + 0.45, 0.28, 0.012, 0.06 + (0.69 / 3) * (k + 1) - 0.05, 0.012);
}

/**
 * 本棚（0.9 × 0.32 × H1,800）: 側板・天板・地板と棚板 4 枚のオープン棚に、本を数段。
 * 以前は箱の中に棚板を入れた形で、外から棚が見えず「黒い直方体」に見えていた（第 4 部 種類 10）
 */
function openShelf(fr: Frame, u: number, v: number, seedKey: string) {
  if (off('FURN_LOOK')) {
    fr.box('f.cabinet', u, v, 0.9, 0.32, 0, 1.8);
    return;
  }
  const W = 0.9, D = 0.32, H = 1.8, t = 0.022;
  for (const sg of [-1, 1]) fr.box('f.wood', u + sg * (W / 2 - t / 2), v, t, D, 0, H);
  fr.box('f.wood', u, v, W - 2 * t, 0.012, 0.06, H - 0.06); // 背板
  fr.box('f.wood', u, v, W - 2 * t, D, 0, 0.06);
  fr.box('f.wood', u, v, W - 2 * t, D, H - t, t);
  const seed = [...seedKey].reduce((a, ch) => a + ch.charCodeAt(0), 0);
  for (let i = 1; i < 5; i++) {
    const y = 0.06 + i * ((H - 0.06) / 5);
    fr.box('f.wood', u, v + 0.012, W - 2 * t, D - 0.012, y - t, t);
  }
  // 本は下から 3 段（上の 2 段は空けて、物を減らす）
  for (let i = 0; i < 3; i++) {
    const y = 0.06 + i * ((H - 0.06) / 5);
    books(fr, u, v + 0.03, W - 2 * t - 0.04, 0.24, y, (H - 0.06) / 5 - 0.05, seed + i * 7);
  }
}

function nightstand(fr: Frame, u: number, v: number, lights: LightPoint[], roomId: string) {
  fr.box('f.wood', u, v, 0.45, 0.4, 0, 0.5);
  fr.cyl('f.metal', u, v + 0.2, 0.06, 0.5, 0.02);
  fr.cyl('f.metal', u, v + 0.2, 0.01, 0.52, 0.3);
  fr.cyl('f.lampShade', u, v + 0.2, 0.12, 0.72, 0.2);
  // 灯りだけ（本・器は置かない。STYLE 8 章「物を減らす」）
  addProp();
  lights.push({ pos: fr.point(u, v + 0.2, 0.8), kind: 'lamp', roomId });
}

function layoutBedroom(ctx: RoomCtx, big: boolean) {
  const { R } = ctx;
  const W = R.maxX - R.minX;
  const D = R.maxZ - R.minZ;
  const bw = big ? (Math.min(W, D) > 3.2 ? 1.6 : 1.4) : 1.0;
  // 窓の少ない壁から順に試す（ナイトテーブル付き → ベッドのみ の順）
  const order = (['n', 's', 'e', 'w'] as Side[]).sort((a, b) => ctx.windows[a] - ctx.windows[b]);
  type Spot = { s: Side; f: Frame; len: number; u: number; depth: number; withStands: boolean };
  let placed: Spot | null = null;
  // 戸の前に少し掛かるだけの置き方（ほかに置ける辺が無いときの控え。ベッドの無い寝室にはしない）
  let fallback = null as Spot | null;
  for (const withStands of big ? [true, false] : [false]) {
    for (const s of order) {
      const { f, len } = sideFrame(ctx, s);
      const depth = s === 'n' || s === 's' ? D : W;
      if (depth < 2.5) continue;
      // 1 人用のベッドは、戸から遠い方の隅に寄せる（御社の実例の子ども室・個室: ベッドは隅に寄せ、床を広く空ける。
      // 以前は壁の真ん中に置き、両脇に半端なすき間ができていた。第 4 部 種類 10）
      const corner = !big && !off('BED_CORNER') && ctx.env.floor ? cornerSign(ctx, ctx.env.floor, f) * (len / 2) : 0;
      // 隅 → 反対の隅 → 真ん中の順に、収まる所を探す
      for (const pref of corner ? [corner, -corner, 0] : [0]) {
        const u = findSpot(ctx, s, withStands ? bw + 1.0 : bw + 0.1, len, pref);
        if (u == null) continue;
        // 図面のソファ・収納の上や、戸の前にはベッドを置かない（ソファの上にベッドが重なっていた。第 4 部 種類 10）
        // 斜めの壁・図面の家具・戸の前を避けて、壁沿いに 60cm までずらす
        const uf = fitAlong('bed', f, u, 0.02, ctx.env, { w: bw });
        if (uf == null) {
          const ud = fallback || pref ? null : fitAlong('bed', f, u, 0.02, ctx.env, { w: bw }, { doors: false });
          if (ud != null) fallback = { s, f, len, u: ud, depth, withStands };
          continue;
        }
        placed = { s, f, len, u: uf, depth, withStands };
        break;
      }
      if (placed) break;
    }
    if (placed) break;
  }
  placed ??= fallback;
  if (ctx.has.has('bed')) placed = null;
  if (placed) {
    const { s, f, u, depth } = placed;
    place('bed', f, u, 0.02, ctx.env, { w: bw });
    if (placed.withStands) {
      place('nightstand', f, u - bw / 2 - 0.3, 0.02, ctx.env);
      place('nightstand', f, u + bw / 2 + 0.3, 0.02, ctx.env);
    }
    // ラグは敷かない・鉢も置かない（寝室はベッドと枕元の灯りだけ。STYLE 8 章「物を減らす」）
    // 机（子ども室・小さい部屋）
    if (!big) {
      const other = opposite[s];
      const { f: of, len: olen } = sideFrame(ctx, other);
      const du = findSpot(ctx, other, 1.1, olen, 0);
      if (du != null && depth > 3.0) place('desk', of, du, 0.02, ctx.env);
    } else {
      const { f: of, len: olen } = sideFrame(ctx, opposite[s]);
      const du = findSpot(ctx, opposite[s], 1.2, olen, olen / 4);
      // 寝室に収納の箱は足さない（STYLE 8 章「寝室はベッドと枕元の灯りだけ」。御社の実例の寝室にも置き家具の収納は無い。
      // 以前は向かいの壁にチェストを置き、引戸の前をふさぐ部屋があった。第 4 部 種類 10）
      if (off('BED_NO_CHEST') && du != null && depth > 3.4) place('cabinet', of, du, 0.02, ctx.env);
    }
    return;
  }
}

/** 壁沿いの枠 fr で、部屋の戸（戸・引戸・開口）から遠い方の端の向き（+1 = along の向き、−1 = 逆）。戸が無ければ −1 */
function cornerSign(ctx: RoomCtx, f: Floor, fr: Frame): 1 | -1 {
  const { R } = ctx;
  let sum = 0;
  for (const o of f.openings) {
    if (o.kind === 'window' || o.kind === 'shutter') continue;
    const wl = f.walls.find((w) => w.id === o.wallId);
    if (!wl) continue;
    const L = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y) || 1;
    const tm = (o.t0 + o.t1) / 2;
    const mx = (wl.a.x + ((wl.b.x - wl.a.x) * tm) / L) * MM;
    const mz = (wl.a.y + ((wl.b.y - wl.a.y) * tm) / L) * MM;
    if (mx < R.minX - 0.4 || mx > R.maxX + 0.4 || mz < R.minZ - 0.4 || mz > R.maxZ + 0.4) continue;
    sum += V(mx, fr.origin.y, mz).sub(fr.origin).dot(fr.along);
  }
  return sum < -0.05 ? 1 : -1;
}

/** 部屋の内側の矩形の辺のうち、通り口（戸・引戸・開口）がある辺と、その区間の中心（辺の u 座標）。無ければ null */
function doorSideOf(ctx: RoomCtx, f: Floor): { s: Side; u: number; w: number } | null {
  const { R } = ctx;
  let best: { s: Side; u: number; w: number; d: number } | null = null;
  for (const o of f.openings) {
    if (o.kind === 'window' || o.kind === 'shutter') continue;
    const wl = f.walls.find((w) => w.id === o.wallId);
    if (!wl) continue;
    const L = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y) || 1;
    const tm = (o.t0 + o.t1) / 2;
    const mx = (wl.a.x + ((wl.b.x - wl.a.x) * tm) / L) * MM;
    const mz = (wl.a.y + ((wl.b.y - wl.a.y) * tm) / L) * MM;
    const inX = mx > R.minX - 0.05 && mx < R.maxX + 0.05;
    const inZ = mz > R.minZ - 0.05 && mz < R.maxZ + 0.05;
    const cands: [Side, number][] = [];
    if (inX) cands.push(['n', Math.abs(mz - R.minZ)], ['s', Math.abs(mz - R.maxZ)]);
    if (inZ) cands.push(['w', Math.abs(mx - R.minX)], ['e', Math.abs(mx - R.maxX)]);
    for (const [sd, d] of cands) {
      if (d > 0.4 || (best && best.d <= d)) continue;
      const { f: fr } = sideFrame(ctx, sd);
      best = { s: sd, u: V(mx, fr.origin.y, mz).sub(fr.origin).dot(fr.along), w: Math.abs(o.t1 - o.t0) * MM, d };
    }
  }
  return best ? { s: best.s, u: best.u, w: best.w } : null;
}

/**
 * ホームエレベーター（家庭用・かご 1 坪弱）を区画の中に描く。かごは EV の区画がある一番下の階に置き、
 * 上の階は昇降路（暗い穴・案内のレール）と乗り場の戸だけ。戸は図面の通り口の側に付ける。
 * かご: 白い鋼板の壁 3 面（H2,100）、奥の壁に手すり、戸の脇に操作盤、ステンレスの戸（閉じた 2 枚引き）
 */
function layoutElevator(ctx: RoomCtx, model: BuildingModel, f: Floor) {
  const { R } = ctx;
  const cx = (R.minX + R.maxX) / 2 / MM;
  const cz = (R.minZ + R.maxZ) / 2 / MM;
  // 同じ位置に EV がある階のうち一番下か
  const lowest = !model.floors.some((g) => g.level < f.level && g.rooms.some((r) => isElevatorRoom(r) && pointInPolygon({ x: cx, y: cz }, r.polygon)));
  const door = doorSideOf(ctx, f) ?? { s: 'n' as Side, u: 0, w: 0.8 };
  const { f: df, len } = sideFrame(ctx, door.s);
  const depth = door.s === 'n' || door.s === 's' ? R.maxZ - R.minZ : R.maxX - R.minX;
  const dw = Math.max(0.7, Math.min(0.9, door.w - 0.05));
  const du = Math.max(-len / 2 + dw / 2 + 0.08, Math.min(len / 2 - dw / 2 - 0.08, door.u));
  const H = Math.min(2.1, ctx.env.ceilingY - 0.05);
  // 乗り場の戸（ステンレスの 2 枚引き。閉じた形）と枠。どの階にも付く
  const doors = (v: number) => {
    for (const sg of [-1, 1]) df.box('f.stainless', du + sg * (dw / 4 + 0.001), v, dw / 2 - 0.004, 0.025, 0, H);
    for (const sg of [-1, 1]) df.box('f.stainless', du + sg * (dw / 2 + 0.03), v - 0.01, 0.06, 0.045, 0, H + 0.06);
    df.box('f.stainless', du, v - 0.01, dw + 0.12, 0.045, H, 0.06);
  };
  doors(0.0);
  if (!lowest) {
    // 昇降路: 床は張らず暗い穴に見せる（かごは下の階）。奥の壁に案内のレール 2 本
    ctx.mb.aabb('f.carcass', V(R.minX - 0.02, ctx.y - 0.02, R.minZ - 0.02), V(R.maxX + 0.02, ctx.y + 0.004, R.maxZ + 0.02));
    for (const sg of [-1, 1]) df.box('f.stainless', sg * Math.min(0.45, len / 2 - 0.15), depth - 0.08, 0.05, 0.06, 0, ctx.env.ceilingY - 0.02);
    return;
  }
  // かごの床（灰色の床材）
  ctx.mb.aabb('f.carcass', V(R.minX, ctx.y - 0.005, R.minZ), V(R.maxX, ctx.y + 0.012, R.maxZ));
  const t = 0.03;
  const v0 = 0.06;
  // 奥の壁と左右の壁
  df.box('f.steelWhite', 0, depth - t, len, t, 0.012, H);
  for (const sg of [-1, 1]) df.box('f.steelWhite', sg * (len / 2 - t / 2), v0, t, depth - v0, 0.012, H);
  // 戸の側の壁（戸の両脇）
  const left = du - dw / 2 - (-len / 2);
  const right = len / 2 - (du + dw / 2);
  if (left > 0.02) df.box('f.steelWhite', -len / 2 + left / 2, v0, left, t, 0.012, H);
  if (right > 0.02) df.box('f.steelWhite', len / 2 - right / 2, v0, right, t, 0.012, H);
  // かごの戸（乗り場の戸の内側）
  for (const sg of [-1, 1]) df.box('f.stainless', du + sg * (dw / 4 + 0.001), v0 + t, dw / 2 - 0.004, 0.02, 0.012, H - 0.02);
  // 奥の壁の手すり（H850）と、戸の脇の操作盤
  df.box('f.stainless', 0, depth - t - 0.06, Math.min(0.8, len - 0.3), 0.03, 0.85, 0.03);
  const pu = du + (right > 0.25 ? 1 : -1) * (dw / 2 + 0.12);
  df.box('f.screen', pu, v0 + t, 0.1, 0.012, 0.95, 0.3);
}

/** 机の幅（図面から読んだ幅。0.9〜2.4 m） */
const deskWidth = (w?: number) => Math.max(0.9, Math.min(2.4, w ?? 1.0));

function desk(fr: Frame, u: number, v: number, w?: number) {
  const W = deskWidth(w);
  // 天板と板脚、奥に配線を隠す幕板（造作のデスクの納まり）
  fr.box('f.wood', u, v, W, 0.58, 0.7, 0.03);
  for (const sg of [-1, 1]) fr.box('f.wood', u + sg * (W / 2 - 0.015), v, 0.03, 0.56, 0, 0.7);
  fr.box('f.wood', u, v + 0.02, W - 0.06, 0.02, 0.45, 0.25);
  // モニター（薄い板と細い脚）
  fr.box('f.screen', u, v + 0.1, 0.56, 0.012, 0.82, 0.33);
  fr.box('f.metal', u, v + 0.106, 0.03, 0.01, 0.732, 0.1);
  fr.box('f.metal', u, v + 0.06, 0.2, 0.12, 0.73, 0.006);
  // 椅子: 食卓と同じ椅子（御社の事例は Y チェア）。以前は布の板 2 枚に 1 本脚で、椅子に見えなかった
  if (vocab.chair === 'y') {
    yChair(fr, u, v + 0.58 + 0.2, 1);
    return;
  }
  const cv = v + 0.58 + 0.2;
  fr.box('f.fabric2', u, cv - 0.22, 0.43, 0.43, 0.42, 0.045);
  fr.box('f.wood', u, cv - 0.21, 0.41, 0.41, 0.395, 0.025);
  for (const lu of [-0.17, 0.17]) for (const lv of [-0.17, 0.17]) fr.cyl('f.wood', u + lu, cv + lv, 0.013, 0, 0.395, 10);
  for (const lu of [-0.17, 0.17]) fr.cyl('f.wood', u + lu, cv + 0.17, 0.012, 0.395, 0.32, 10);
  fr.box('f.wood', u, cv + 0.17 - 0.012, 0.4, 0.024, 0.6, 0.12);
}

function layoutStudy(ctx: RoomCtx) {
  // 図面に造作のカウンター・机が描かれていれば、それだけ（自動の机・本棚を足さない）
  if (ctx.has.has('builtin') || ctx.has.has('desk')) return;
  const order = (['n', 's', 'e', 'w'] as Side[]).sort((a, b) => ctx.windows[b] - ctx.windows[a]);
  for (const s of order) {
    const { f, len } = sideFrame(ctx, s);
    const u = findSpot(ctx, s, 1.1, len, 0);
    if (u == null) continue;
    // 戸の前・図面の家具に掛かる辺はやめて、次の辺へ
    if (!place('desk', f, u, 0.02, ctx.env)) continue;
    const o = opposite[s];
    const { f: of, len: olen } = sideFrame(ctx, o);
    const su = findSpot(ctx, o, 0.9, olen, 0);
    if (su != null) place('bookshelf', of, su, 0.02, ctx.env);
    return;
  }
}

function layoutJapanese(ctx: RoomCtx) {
  const { R } = ctx;
  // 小上がりの畳コーナー（床が上がった 4.5 帖以下の畳）には何も置かない: 腰掛けて庭を見る場所
  // （御社のご提案: 事例02の畳コーナーは、畳と窓だけ。以前は座卓と座布団 4 枚を置いていた）
  if ((ctx.room.floorOffset ?? 0) > 0 && (R.maxX - R.minX) * (R.maxZ - R.minZ) <= 7.6) return;
  // 4.5 帖に満たない和室（3 帖・4 帖）にも置かない: 座卓と座布団で畳が隠れ、収納・仏間の戸の前がふさがる（第 4 部 種類 10）
  if (!off('SMALL_WASHITSU') && (ctx.room.area ?? 0) > 0 && ctx.room.area < 7.0) return;
  if (ctx.has.has('lowTable') || ctx.has.has('builtin')) return;
  const fr = new Frame(ctx.mb, V((R.minX + R.maxX) / 2, ctx.y, (R.minZ + R.maxZ) / 2), V(1, 0, 0), V(0, 0, 1));
  // 戸の前に掛かって収まらなければ、向きを 90 度変えて試す（座布団の並ぶ向きが戸からそれる）
  if (!place('lowTable', fr, 0, 0, ctx.env)) place('lowTable', new Frame(ctx.mb, fr.origin.clone(), V(0, 0, 1), V(-1, 0, 0)), 0, 0, ctx.env);
}

function layoutBath(ctx: RoomCtx) {
  const { R } = ctx;
  const W = R.maxX - R.minX;
  const D = R.maxZ - R.minZ;
  // 長辺側の壁に浴槽（窓の少ない側。そこが浴室の戸の前になるなら、向かいの長辺へ。第 4 部 種類 10）
  const pref: Side = W >= D ? (ctx.windows.n > ctx.windows.s ? 's' : 'n') : ctx.windows.w > ctx.windows.e ? 'e' : 'w';
  const tub = (sd: Side) => {
    const { len } = sideFrame(ctx, sd);
    return { len: +Math.min(len - 0.05, 1.6).toFixed(2) };
  };
  // 向かいの長辺も戸の前なら、短辺（戸の向かいの壁）も試す
  const others = (['n', 's', 'e', 'w'] as Side[]).filter((sd) => sd !== pref && sd !== opposite[pref] && sideFrame(ctx, sd).len >= 1.4);
  const s = off('BATH_DOOR') ? pref : ([pref, opposite[pref], ...others].find((sd) => fitsAt('bath', sideFrame(ctx, sd).f, 0, 0, ctx.env, tub(sd))) ?? pref);
  const { f } = sideFrame(ctx, s);
  if (!ctx.has.has('bath')) place('bath', f, 0, 0, ctx.env, tub(s));
  // 水栓・鏡
  // 浴槽の向かいの壁。そこが戸・窓なら、開口の無い隣の壁の、浴槽から離れた側へ（鏡が戸の上に掛かっていた）
  const o = opposite[s];
  const mirrorAt = (sd: Side): number | null => {
    const { f: mf, len } = sideFrame(ctx, sd);
    if (sd === o) return isFree(ctx, sd, 0.3 - 0.3, 0.3 + 0.3) ? 0.3 : isFree(ctx, sd, -0.6, 0) ? -0.3 : null;
    // 隣の壁: 浴槽（奥行 0.8）の先の区間で、開口の無い所
    const sf = sideFrame(ctx, s).f;
    for (let u = -len / 2 + 0.3; u <= len / 2 - 0.3; u += 0.1) {
      const v = mf.point(u, 0, 0).sub(sf.origin).dot(sf.inward);
      if (v > 1.0 && isFree(ctx, sd, u - 0.3, u + 0.3)) return u;
    }
    return null;
  };
  for (const sd of off('BATH_DOOR') ? [o] : [o, ...(['n', 's', 'e', 'w'] as Side[]).filter((x) => x !== s && x !== o)]) {
    const u = off('BATH_DOOR') ? 0.3 : mirrorAt(sd);
    if (u == null) continue;
    place('mirror', sideFrame(ctx, sd).f, u, 0, ctx.env);
    break;
  }
}

function layoutWash(ctx: RoomCtx) {
  const order = (['n', 's', 'e', 'w'] as Side[]).sort((a, b) => ctx.windows[a] - ctx.windows[b]);
  // 図面に洗面台・洗濯機が描いてある階には自動で足さない。無い階は 1 組だけ（洗面台は洗面室、洗濯機はランドリー・脱衣室を先に）
  // （以前は洗面室・脱衣室・ランドリーのそれぞれに足し、図面の洗面台とは別にもう 1 組並んでいた。第 4 部 種類 10）
  const mine = (k: 'washstand' | 'washer') => !ctx.wash || ctx.wash[k] === '*' || ctx.wash[k] === ctx.room.id;
  let used: Side | null = null;
  if (ctx.has.has('washstand')) used = sideOfRot(currentItems?.find((it) => it.roomId === ctx.room.id && it.kind === 'washstand')?.rot ?? 0);
  else if (mine('washstand'))
    for (const s of order) {
      const { f, len } = sideFrame(ctx, s);
      const u = findSpot(ctx, s, 0.8, len, -len / 4);
      if (u == null) continue;
      if (!place('washstand', f, u, 0, ctx.env)) continue;
      used = s;
      break;
    }
  if (ctx.has.has('washer') || !mine('washer')) return;
  // 洗面台が無い部屋（ランドリー）にも洗濯機は置く
  if (!used && ctx.wash && ctx.wash.washer !== ctx.room.id) return;
  for (const s of order) {
    if (s === used) continue;
    const { f, len } = sideFrame(ctx, s);
    const u = findSpot(ctx, s, 0.65, len, len / 4);
    if (u == null) continue;
    if (place('washer', f, u, 0.02, ctx.env)) return;
  }
}

/**
 * WIC・ファミリークローゼット（1.5 帖以上の収納）: 長い壁にハンガーパイプを通す。幅 1.6m 以上なら向かい合わせの 2 列。
 * 戸・窓のある壁には付けない（findSpot が避ける）
 */
function layoutCloset(ctx: RoomCtx) {
  const { R } = ctx;
  const W = R.maxX - R.minX;
  const D = R.maxZ - R.minZ;
  if (W * D < 2.2 || ctx.has.has('hanger')) return;
  // 図面の注記から棚を読めた収納（可動棚・固定棚。id が sh）には、推定のハンガーを足さない
  if (currentItems?.some((it) => it.roomId === ctx.room.id && /^sh\d/.test(it.id))) return;
  const longX = W >= D;
  const sides: Side[] = longX ? ['n', 's'] : ['w', 'e'];
  const across = longX ? D : W;
  let placed = 0;
  for (const s of sides) {
    const { f, len } = sideFrame(ctx, s);
    const w = Math.max(0.9, len - 0.1);
    const u = findSpot(ctx, s, w, len, 0) ?? findSpot(ctx, s, Math.max(0.9, w * 0.6), len, 0);
    if (u == null) continue;
    place('hanger', f, u, 0, ctx.env, { w: +Math.min(w, len - 0.1).toFixed(2) });
    placed++;
    // 2 列目は向かい合う壁との間に通路（0.8m）が残るときだけ
    if (across < 0.6 * 2 + 0.8) break;
  }
  void placed;
}

function layoutToilet(ctx: RoomCtx) {
  const { R } = ctx;
  const W = R.maxX - R.minX;
  const D = R.maxZ - R.minZ;
  // 短辺の奥（ドアのない側）
  const cands: Side[] = W < D ? ['n', 's'] : ['w', 'e'];
  if (ctx.has.has('toilet')) return;
  const s = cands.sort((a, b) => ctx.blocked[a].length - ctx.blocked[b].length)[0];
  const { f } = sideFrame(ctx, s);
  place('toilet', f, 0, 0, ctx.env);
}

function layoutEntrance(ctx: RoomCtx, f0?: Floor) {
  // シューズクローク・土間収納のある家は、玄関に下足入れを置かない（靴はそちらにしまう。御社のご提案: 事例02の玄関は何も置かない）
  if (f0?.rooms.some((r) => r.id !== ctx.room.id && /シューズ|ｼｭｰｽﾞ|SIC|SCL|S\.?C\.?L|土間収納|下足/i.test(r.name.normalize('NFKC')))) return;
  const order = (['n', 's', 'e', 'w'] as Side[]).sort((a, b) => ctx.blocked[a].length - ctx.blocked[b].length);
  // 背に壁のある辺だけに置く（玄関とホールの境は壁が無く、下足入れが通り道のまん中に浮いて、上がり口と玄関戸をふさいでいた）
  let spot: { f: Frame; u: number; len: number } | null = null;
  if (off('SHOE_BACKED')) {
    const { f, len } = sideFrame(ctx, order[0]);
    const u = findSpot(ctx, order[0], 1.2, len, 0);
    spot = u == null ? null : { f, u, len };
  } else spot = backedSpot(ctx, order, 1.2);
  if (!spot) return;
  const { f, u, len } = spot;
  if (!place('shoeCabinet', f, u, 0, ctx.env)) return;
  // 下足入れの脇に、丸い鉢の細い木を 1 本（御社の提案パースの玄関ホール）。ただし大きい鉢は 1 邸に 1 つなので、
  // LDK に置かなかった家だけ（全部の部屋を置き終えてから決める）
  const roomId = currentRoomId;
  const occ = currentOcc;
  const items = currentItems;
  pendingEntrancePot ??= {
    roomId,
    run: () => {
      currentRoomId = roomId;
      currentOcc = occ;
      currentItems = items;
      // 狭い玄関では、脇（芯から 0.95m）が壁の外に出て、鉢が玄関の戸の外に立っていた: 部屋の幅に収まる側だけ。無ければ置かない
      const fits = (v: number) => Math.abs(v) + 0.2 <= len / 2 || (globalThis as { __NO_ENTRANCE_POT_FIT?: boolean }).__NO_ENTRANCE_POT_FIT;
      const at = [u + 0.95, u - 0.95].find(fits);
      if (at != null) placePot(f, at, 0.3, ctx.env, 0.9);
    },
  };
}
