/**
 * マテリアルキー → マテリアル。テイスト変更時はここを差し替えるだけで即座に反映される。
 */
import { GROUND_MIX_KEYS, applyGroundMix, applyThinLineFade } from './groundMix';
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { facadeZoneSpec, ZONE_KEY } from './facadeZones3d';
import { finishOfKey, PAINT_KEY, paintSpec } from '../coordinate/wallPaint';

/** 使うときだけ作る外壁の材料（立面図の張り分け・画面で決めた塗り分け） */
const isExtraSkin = (k: string) => k.startsWith(ZONE_KEY) || k.startsWith(PAINT_KEY);
import { leafAtlasTexture } from '../styles/leafAtlas';
import { makeMaterial, nextLook, leafCardTexture, leafSprayTexture, type MatSpec } from '../styles/textures';
import { dayLampsShown, TATAMI, type ExteriorStyle, type InteriorStyle } from '../styles/presets';
import { FABRIC_COLORS } from '../core/types';
import { patchPlanarMirror } from './planarMirror';
import { patchRoomProbe } from './roomProbe';
import { SCALLOP } from './meshBuilder';
import { registerDoorFinishMaterials } from './doorFinish';

/**
 * 鏡に、照明の光の玉を映さない: 部屋の照明は点の光で描いているので、鏡の面にそのまま映ると、まわりがにじんだ白い玉になって
 * 鏡そのものが光って見えた（洗面の絵）。まわりの映り込み（部屋・空）は残し、点の光の照り返しだけを消す。__NO_MIRROR_CALM で切る
 */
export function mirrorNoGlare(m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  if ((globalThis as { __NO_MIRROR_CALM?: boolean }).__NO_MIRROR_CALM) return m;
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n\treflectedLight.directSpecular = vec3( 0.0 );');
  };
  m.customProgramCacheKey = () => 'mirrorNoGlare';
  return m;
}

let scallopTex: THREE.DataTexture | null = null;
/**
 * 壁に落ちるダウンライトの光の明るさの分布（アルファ）。真下を向いた器具（配光の半角 18°、52° で消える）から、
 * 距離 1 の壁の点 (x, z)（x = 横、z = 器具からの下がり）の照度 = 配光 × 1 / (x² + 1 + z²)^1.5。
 * 上の縁は双曲線になる（器具から近い壁ほど、天井のすぐ下から光が始まる）
 */
function scallopTexture(): THREE.DataTexture {
  if (scallopTex) return scallopTex;
  const W = 64;
  const H = 128;
  const sm = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const cb = Math.cos((18 * Math.PI) / 180);
  const cc = Math.cos((52 * Math.PI) / 180);
  const e = new Float32Array(W * H);
  let max = 0;
  for (let j = 0; j < H; j++) {
    const z = SCALLOP.z * (1 - j / (H - 1));
    for (let k = 0; k < W; k++) {
      const x = SCALLOP.u * ((2 * k) / (W - 1) - 1);
      const d2 = x * x + 1 + z * z;
      let v = sm(cc, cb, z / Math.sqrt(d2)) / Math.pow(d2, 1.5);
      // 面の縁で途切れないよう、横と下の端で 0 にする
      v *= 1 - sm(0.7, 1, Math.abs(x) / SCALLOP.u);
      v *= 1 - sm(0.72, 1, z / SCALLOP.z);
      e[j * W + k] = v;
      if (v > max) max = v;
    }
  }
  const data = new Uint8Array(W * H * 4);
  for (let n = 0; n < W * H; n++) data.set([255, 255, 255, Math.round(255 * Math.pow(e[n] / max, 0.85))], n * 4);
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  scallopTex = tex;
  return tex;
}

/** 照明の色を見るときの、写真の白の基準（K） */
const LAMP_WB = 3600;

/** 影の中の線の濃さ（面の色の、線形の明るさに掛ける）: 扉の目地・手掛けの溝／台輪／天井の溝 */
const JOINT_SHADE = 0.32;
const KICK_SHADE = 0.22;
const GAP_SHADE = 0.3;

/** 面の色の影の色（線形の明るさを k 倍）。floor を渡すと、それより暗くはしない */
function shadeOf(hex: string, k: number, floor?: string): string {
  const c = new THREE.Color(hex).multiplyScalar(k);
  if (floor) {
    const m = new THREE.Color(floor);
    c.setRGB(Math.max(c.r, m.r), Math.max(c.g, m.g), Math.max(c.b, m.b));
  }
  return '#' + c.getHexString();
}

/**
 * 照明の色（色温度 K）を、写真の色に直す。電球色（2,700K）をそのまま画面に出すと橙色（255, 167, 87）で、
 * 夜の室内が一面の橙になる。建築写真はカメラの白の基準を照明に寄せて撮る（LAMP_WB）ので、暖かい白に見える
 */
export function lampTint(kelvin: number): THREE.Color {
  const k2c = (k: number) => {
    const t = k / 100;
    const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
    const c = (x: number) => Math.max(0, Math.min(255, x)) / 255;
    return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
  };
  const lamp = k2c(kelvin);
  const wb = k2c(LAMP_WB);
  const out = new THREE.Color(lamp.r / wb.r, lamp.g / wb.g, lamp.b / wb.b);
  const m = Math.max(out.r, out.g, out.b) || 1;
  return out.multiplyScalar(1 / m);
}

/** 室内の素材（内装・家具）か。室内の拡散光の倍率（roomProbe.ts の roomIndirect）を掛ける素材 */
export function isIndoorKey(key: string): boolean {
  return key.startsWith('int.') || key.startsWith('f.');
}

/** 階段の踏板の木（指定が無いとき）: 木の床ならその木。タイル・石の床の内装は、家具の木（食卓・造作と同じ木）に合わせる */
export function stairWoodSpec(i: InteriorStyle): MatSpec {
  return i.floor.pattern === 'woodFloor' || i.floor.pattern === 'herringbone' ? { ...i.floor, pattern: 'wood' } : { ...i.furniture.wood, pattern: 'wood' };
}

/**
 * 地面の塗り分けの色（御社の建った家に寄せた既定）: 駐車場の土間コンは白っぽく、砂利は黒〜グレーの割栗の色。
 * 砂利でない地面・コンクリートでない駐車場は、テイストの色のまま（null）。__NO_GROUND_PAINT で全部 null（元の「一段落とした中間のグレー」）
 */
export function groundPaintSpecs(L: ExteriorStyle['landscape']): { ground: MatSpec | null; driveway: MatSpec | null } | null {
  if ((globalThis as { __NO_GROUND_PAINT?: boolean }).__NO_GROUND_PAINT) return null;
  return {
    ground: L.ground.pattern === 'gravel' ? { ...L.ground, color: '#817f7b', color2: '#6c6a67' } : null,
    driveway: L.driveway.pattern === 'concrete' ? { ...L.driveway, color: '#c6c3bd', color2: '#bfbcb6' } : null,
  };
}

/** 主室（LDK）の天井の器具・壁に落ちる光の鍵（building.ts の MAIN_LAMP_SUFFIX = ':main'）。昼・朝は見せない */
export const MAIN_LAMP_KEYS = ['f.downlight:main', 'f.downlightRing:main', 'f.coveGlowScallop:main'] as const;

/** 材料を作るときの条件（時間帯・色の上書きなど） */
export interface RegistryOpts {
  wallColor?: string;
  doorColor?: string;
  night?: boolean;
  evening?: boolean;
  clay?: boolean;
  townLook?: 'color';
  /** 軒の出が 600 以上で、軒天の仕上げを選んでいない: 軒天を、庇・ポーチの裏と同じ木の板にする */
  soffitWood?: boolean;
  /** 画面で選んだアクセント外壁の商品 id（立面図の張り分けの範囲より優先: facadeZones3d.ts） */
  accentChosen?: string;
}

/** タイル・モルタル・石の床か（木の床でない）。このテイストでは、テラス・庭のデッキを LDK の床と同じ素材で続ける */
export function hardFloor(s: MatSpec): boolean {
  return s.pattern !== 'woodFloor' && s.pattern !== 'herringbone' && s.pattern !== 'wood' && s.pattern !== 'tatami';
}

/** 外の天井（庇の裏・ポーチの天井・深い軒の軒天）に張る板: 内装の木（家具・造作の木）と同じ色の羽目板 */
export function soffitBoardSpec(i: InteriorStyle): MatSpec {
  const w = i.furniture.wood;
  return { pattern: 'woodSiding', color: w.color, color2: w.color2 ?? w.color, roughness: 0.72, size: 0.1 };
}

/**
 * 軒天を木の板にするか: 軒の出が 600 以上で、軒天の仕上げを選んでいないとき（御社の外観: 深い軒の軒天は木。
 * 軒 100 の箱型は、外壁と同じ色の塗りのまま。選んだ仕上げがあればそれを使う）。3D（viewer）と説明文（cuts）で同じ決め方
 */
export function deepEavesWood(eavesMm: number, soffitChosen: boolean): boolean {
  return eavesMm >= 600 && !soffitChosen;
}

/** 外の天井の板（庇の裏・ポーチの天井。深い軒は軒天も）: 軒天に木を選んであればその木、無ければ内装の木と同じ色の板 */
export function outdoorCeilingBoard(e: ExteriorStyle, i: InteriorStyle): MatSpec {
  return e.roof.soffit.pattern === 'woodSiding' || e.roof.soffit.pattern === 'wood' ? e.roof.soffit : soffitBoardSpec(i);
}

export class MaterialRegistry {
  private map = new Map<string, THREE.Material>();
  private fallback = new THREE.MeshStandardMaterial({ color: '#cccccc', roughness: 0.8 });

  constructor(
    public ext: ExteriorStyle,
    public int: InteriorStyle,
    public opts: RegistryOpts = {},
  ) {
    this.rebuild();
    nextLook();
  }

  /** その鍵の材料があるか（get は無いとき代わりの材料を返すので、材料を書き換える前に確かめる） */
  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): THREE.Material {
    const m = this.map.get(key);
    if (m) return m;
    if (isExtraSkin(key) && !this.opts.clay) return this.zone(key);
    return this.map.get(key.split(':')[0]) ?? this.fallback;
  }

  /** 今ある、立面図の張り分けの材料のキー */
  zoneKeys(): string[] {
    return [...this.map.keys()].filter(isExtraSkin);
  }

  /** 立面図の張り分けの材料（使う範囲があるときだけ作る） */
  private zone(key: string): THREE.Material {
    const e = this.ext;
    const wall = this.opts.wallColor ? { ...e.wall, color: this.opts.wallColor } : e.wall;
    const m = makeMaterial(key.startsWith(PAINT_KEY) ? paintSpec(finishOfKey(key), { ...e, wall }) : facadeZoneSpec(key, e, wall, this.opts.accentChosen));
    m.name = key;
    patchRoomProbe(m, false);
    // 影の受け方は、となりの外壁と同じにする
    m.shadowSide = this.map.get('ext.wall')?.shadowSide ?? m.shadowSide;
    this.map.set(key, m);
    return m;
  }

  update(ext: ExteriorStyle, int: InteriorStyle, opts: RegistryOpts = {}) {
    this.ext = ext;
    this.int = int;
    this.opts = opts;
    this.rebuild();
    nextLook();
  }

  /** シーン内の Mesh のマテリアルを再割り当て */
  apply(root: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.userData.matKey) m.material = this.get(m.userData.matKey);
    });
  }

  private rebuild() {
    for (const k of [...this.map.keys()]) if (isExtraSkin(k)) this.map.delete(k);
    const e = this.ext;
    const i = this.int;
    const M = (s: MatSpec, side?: THREE.Side) => makeMaterial(s, { side });
    /** 戸・板張りの壁: 木目を縦に流す（家具・踏板は部材の長さの向き） */
    const vgrain = (s: MatSpec): MatSpec => (s.pattern === 'wood' ? { ...s, grainV: true } : s);
    const color = (c: string, rough = 0.6, metal = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: metal, ...extra });
    const wall: MatSpec = this.opts.wallColor ? { ...e.wall, color: this.opts.wallColor } : e.wall;
    const night = !!this.opts.night;
    // 夕景・夜景（街並みの窓に明かりが点く）
    const dusk = night || !!this.opts.evening;
    const set = (k: string, m: THREE.Material) => this.map.set(k, m);

    // 外装
    set('ext.wall', M(wall));
    set('ext.accent', M(e.accent ?? wall));
    // 外壁の天端（笠木）は外壁の色に合わせて少し暗く（黒い家に白い縁が出ないように）
    set('ext.wallTop', M(wall));
    set('ext.foundation', M(e.foundation));
    // 地下階の外壁（コンクリート打放し。外壁の塗りより一段暗いグレーで、家を載せる基壇に見せる。STYLE 2 章「基壇・塀にコンクリート打放し風」）
    set('ext.basement', M({ pattern: 'concrete', color: '#8b8984', roughness: 0.9 }));
    set('ext.drip', color(e.frame.color, 0.35, Math.max(0.5, e.frame.metalness)));
    set('ext.frame', color(e.frame.color, 0.35, Math.max(0.5, e.frame.metalness)));
    set('ext.door', M(vgrain(e.entranceDoor)));
    set('ext.roof', M(e.roof.material));
    set('ext.fascia', color(e.roof.fascia, 0.6, 0.1));
    // 屋根の小口の、笠木より下の部分: 外壁と同じ仕上げ（屋根の際に細い笠木 1 本だけが見える。roof.ts の fasciaQuad）
    set('ext.fascia:low', M(wall));
    // 外の木は「天井」に使う（御社の外観: 軒・庇のある 5/5 邸で、軒天・庇・ポーチの裏が木。STYLE 8 章）。
    // 庇の裏・ポーチの天井は、内装の木と同じ色の板（軒天に木を選んであれば、その木にそろえる）。
    // 軒天そのものは、軒の出が 600 以上で仕上げを選んでいないときだけ同じ板に（軒 100 の箱型は、外壁と同じ色の塗りのまま）
    const soffitBoard = outdoorCeilingBoard(e, i);
    set('ext.soffit', M(this.opts.soffitWood ? soffitBoard : e.roof.soffit));
    set('ext.soffit:porch', M(soffitBoard));
    set('ext.gutter', color(e.roof.fascia, 0.5, 0.2));
    set('ext.canopy', color(e.roof.fascia, 0.5, 0.2));
    set('ext.canopy:soffit', M(soffitBoard));
    set('ext.balcony', M({ pattern: 'woodFloor', color: '#8a7a68', color2: '#76685a', roughness: 0.8 }));
    // 外構: ガレージ・カーポート・駐車場の土間コンクリート、テラスのタイル、ガレージのシャッター（ガルバの横スラット）
    set('ext.concrete', color('#b8b5ae', 0.92));
    // テラス: タイル・モルタル・石の床のテイストでは、LDK の床と同じ素材で外へ続ける（窓の内と外が 1 枚の床に見える。
    // 御社のご提案: 床のタイルをテラス・中庭へ同じ目地で続ける。STYLE 8 章）。木の床のテイストは今までどおり玄関の床の素材。
    // 外の日なたで光りすぎないよう、艶だけ少し落とす
    const outFloor: MatSpec | null = hardFloor(i.floor) ? { ...i.floor, roughness: Math.max(i.floor.roughness ?? 0.6, 0.6) } : null;
    set('ext.terrace', M(outFloor ?? i.entranceFloor));
    // シャッター: スラットの陰影は模様で出す（細い黒い線を形で並べると、離れたときに破線にちらつく）
    // ガレージの扉: サッシと同じ色の、平らな大きい板を横に重ねた扉（オーバースライダー）。
    // 以前は銀色の巻き上げシャッター（細いスラット＋箱）で、外観の正面でそこだけ安く見えていた
    // （御社のご提案: 事例01の正面は、黒い平らな扉が外壁の暗い枠に納まる）
    set('ext.shutter', M({ pattern: 'slat', color: e.frame.color, size: 0.5, tile: 1.0, roughness: 0.5, metalness: 0.3, normalStrength: 0.12 }));
    // 透明ガラス（Low-E クリア）: ほぼ無色で、映り込みは控えめに。色付き・濃い不透明度だとスモークガラスのように外が曇って見える
    const glass = new THREE.MeshPhysicalMaterial({
      color: '#f2f6f7',
      metalness: 0,
      roughness: 0.02,
      transparent: true,
      opacity: night ? 0.08 : 0.13,
      envMapIntensity: 1.1,
      side: THREE.DoubleSide,
      depthWrite: false,
      ior: 1.5,
      specularIntensity: 1,
    });
    glass.userData.isGlass = true;
    set('ext.glass', glass);
    const frosted = new THREE.MeshPhysicalMaterial({
      color: night ? '#fff1d6' : '#eef2f4',
      roughness: 0.5,
      transparent: true,
      opacity: 0.85,
      emissive: night ? '#ffcf8a' : '#000000',
      emissiveIntensity: night ? 0.6 : 0,
      side: THREE.DoubleSide,
    });
    frosted.userData.isGlass = true;
    set('ext.glassFrosted', frosted);

    // 内装
    set('int.wall', M(i.wall));
    set('int.accent', M(vgrain(i.accentWall ?? i.wall)));
    // 個室（寝室・子ども部屋）の壁と天井（building.ts の PRIVATE_WALL_KEY・PRIVATE_CEILING_KEY）
    set('int.wall:private', M(i.privateWall ?? i.wall));
    set('int.ceiling:private', M(i.privateCeiling ?? i.ceiling));
    set('int.bathWall', M({ pattern: 'tileFloor', color: '#e9e7e2', roughness: 0.35, tile: 1.8 }));
    set('int.wallTop', color('#e9e6e0', 0.9));
    // 輪切り模型の切り口（白い断面）
    set('cut.face', color('#f6f4f0', 0.95));
    // 輪切り・断面の切り口に見える土（落ち着いた灰茶。地下階のまわり・傾斜地の地盤）
    set('cut.soil', color('#7d7163', 0.98));
    // 断面に立たせる人の影絵（大きさの手がかり。壁の灰色に沈まない墨色）
    set('cut.figure', color('#2e3136', 0.95));
    set('cut.north', color('#2a2d33', 0.8));
    set('int.ceiling', M(i.ceiling));
    // LDK だけの天井（板張りなど）。指定が無ければ ceiling と同じ
    set('int.ceilingMain', M(i.ceilingMain ?? i.ceiling));
    set('int.floor', M(i.floor));
    set('int.wetFloor', M(i.wetFloor));
    set('int.entranceFloor', M(i.entranceFloor));
    set('int.tatami', M(TATAMI));
    // 既定: 室内の壁と同じ色のフラット扉（KAMIYA フルハイトドアをクロスになじませる納まり）
    set('int.door', M(vgrain(this.opts.doorColor ? (this.opts.doorColor === 'wood' ? { pattern: 'wood', color: '#b89572', color2: '#a2805d', roughness: 0.55 } : this.opts.doorColor === 'preset' ? i.door : { pattern: 'paint', color: this.opts.doorColor, roughness: 0.55 }) : { pattern: 'paint', color: i.wall.color, roughness: 0.6 })));
    // 戸ごとに選ぶ仕上げ（クロスになじむ戸・木の戸・ガラスの戸の框）の素材
    registerDoorFinishMaterials(set, (sp) => M(sp), e, i, this.opts.doorColor, night);
    set('int.trim', color(i.trim, 0.5));
    // 壁と同じ色の収納の扉の目地: 扉の色の影（面より一段暗い線）
    set('int.doorJoint', new THREE.MeshStandardMaterial({ color: ((this.map.get('int.door') as THREE.MeshStandardMaterial).color ?? new THREE.Color('#ffffff')).clone().multiplyScalar(JOINT_SHADE), roughness: 0.8 }));
    // 木の見切り（窓の額縁・室内窓の枠・腰壁の笠木）: 家具・造作と同じ木
    set('int.woodTrim', M(i.furniture.wood));
    // 踏板の木: 木の床ならその木。タイル・石の床の内装は、家具の木（食卓・造作と同じ木）に合わせる
    // （以前は決め打ちのオーク色で、暗い色の内装に明るい橙色の階段が立っていた。事例01のご提案は、暗い木の踏板）
    // 12 点の素材（heroMats）が入のときは、踏板・木の見切りも同じ突板の質感で（木の床の質感は、踏板には付けない）
    const veneer = (sp: MatSpec): MatSpec => (focusOn('heroMats') && sp.pattern === 'wood' ? { ...sp, hero: 'oakVeneer' } : sp);
    set('int.stairs', M(veneer(stairWoodSpec(i))));
    // 踏板の色（こだわりの参考資料で階段ごとに選べる。指定が無ければ int.stairs = 床に合わせた木）
    set('int.stairs@oak', M(veneer({ pattern: 'wood', color: '#c2a071', color2: '#ad8c5f', roughness: 0.5 })));
    set('int.stairs@walnut', M(veneer({ pattern: 'wood', color: '#5e4634', color2: '#4e3a2b', roughness: 0.5 })));
    set('int.stairs@white', M(veneer({ pattern: 'wood', color: '#e9e4da', color2: '#dfd9cd', roughness: 0.55 })));
    set('int.stairs@black', M(veneer({ pattern: 'wood', color: '#2e2b29', color2: '#252321', roughness: 0.55 })));
    set('int.stairs@mortar', M({ pattern: 'plaster', color: '#9d9b95', color2: '#95938d', roughness: 0.62, normalStrength: 0.16 }));
    // 木の塊（昇り口の木の箱・ひな壇の台）の側面: 踏板と同じ素材。キーだけ分けて、木目を部材ごとに回さず横に通す（meshBuilder の GRAIN_KEY）
    for (const k of ['', '@oak', '@walnut', '@white', '@black', '@mortar']) set(`int.stairsMass${k}`, this.map.get(`int.stairs${k}`)!.clone());
    set('int.slab', color('#b9b5ae', 0.95));

    // 家具
    const F = i.furniture;
    set('f.wood', M(F.wood));
    if (focusOn('heroMats')) {
      // 木口: 長手に木目を通した部材の、両端の断面（meshBuilder の endKey）
      const end = (sp: MatSpec): MatSpec => ({ pattern: 'wood', color: sp.color, roughness: 0.7, hero: 'oakEnd' });
      if (F.wood.pattern === 'wood') {
        set('f.wood:end', M(end(F.wood)));
        set('f.wood@light:end', M(end({ ...F.wood, color: '#d6c2a0' })));
        set('f.wood@dark:end', M(end({ ...F.wood, color: '#5b4432' })));
      }
      for (const [k, c] of [['', stairWoodSpec(i).color], ['@oak', '#c2a071'], ['@walnut', '#5e4634'], ['@white', '#e9e4da'], ['@black', '#2e2b29']]) set(`int.stairs${k}:end`, M(end({ pattern: 'wood', color: c })));
    }
    set('f.fabric', M(F.fabric));
    set('f.fabric2', M(F.fabric2));
    // 家具ごとの素材の切替（3D で選んだ物の「素材」）: 木の色味 2 段階（標準はテイストの色）と張地の色。
    // 家具の部品は 'f.wood' などのキーで作られ、MeshBuilder.keyMap で 'f.wood@dark' に差し替わる
    set('f.wood@light', M({ ...F.wood, color: '#d6c2a0', color2: '#c4ac86' }));
    set('f.wood@dark', M({ ...F.wood, color: '#5b4432', color2: '#4b3728' }));
    for (const [k, , c1, c2] of FABRIC_COLORS) {
      if (!c1) continue;
      set(`f.fabric@${k}`, M({ ...F.fabric, color: c1 }));
      set(`f.fabric2@${k}`, M({ ...F.fabric2, color: c2 }));
    }
    // 鉄（階段の桁・手すり・家具の脚）: 黒皮鉄などの暗い色は金属の光り方、グレーなどの明るい色は塗装の鉄（焼付塗装）。
    // 明るい色を金属のままにすると、室内の弱い映り込みでは色が沈んで、グレーの手すりが黒く見えていた
    set('f.metal', new THREE.Color(F.metal).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).l > 0.4 ? color(F.metal, 0.5, 0.2) : color(F.metal, 0.35, 0.8));
    set('f.handle', color('#262626', 0.4, 0.6));
    // 黒の塗りつぶし塗装（木製スケルトン階段の側板など。金属の光り方をさせない）
    set('f.paintBlack', color('#242424', 0.62, 0.05));
    // 白く塗った鉄（階段の骨組み・手すりを白にする指定）
    set('f.steelWhite', color('#eceae5', 0.5, 0.15));
    set('f.hood', color('#e9e7e3', 0.45, 0.2));
    // LINE KITCHEN: ステンレス（バイブレーション）のシンク、レンジフードのシルバー／ブラック、キャビネット内部のチャコールグレー
    set('f.stainless', color('#b9bbbd', 0.32, 0.9));
    // 白系のキッチンのフード（ステンレス・白）。金属感を強くすると、室内の弱い映り込みでは黒く沈んで「黒いフード」に見えていた
    set('f.hoodSilver', color('#dcdcda', 0.42, 0.25));
    set('f.hoodDark', color('#1b1b1b', 0.45, 0.6));
    // 額（生成りの紙の面と、細い木の縁。絵柄は持たない）
    set('f.art', color('#e9e4d8', 0.95, 0));
    set('f.artFrame', color('#3a342c', 0.6, 0.05));
    // トイレの奥の壁の色の面（濃いグレーの塗り壁）
    set('f.wetAccent', color('#6f6e6b', 0.92, 0));
    // キッチンの背面の壁のタイル（グレー・目地は同色。色の面 1 枚で、模様の画像は持たない）
    set('f.kitchenTile', color('#8a8d8b', 0.38, 0.02));
    // Y チェアのペーパーコードの座（生成りの紙紐）
    set('f.cord', color('#d8c8a6', 0.95, 0));
    // 造作本棚に並べる本（落ち着いた色の背表紙）
    set('f.book1', color('#6f6253', 0.85));
    set('f.book2', color('#3e4246', 0.8));
    set('f.book3', color('#a99a83', 0.85));
    // ペンダントの笠（マットな生成りの白。少し光を帯びる）
    set('f.shade', color('#f1ece3', 0.85, 0, { emissive: new THREE.Color('#ffe0b8'), emissiveIntensity: night ? 1.2 : 0.12 }));
    // 和紙の球のペンダントの骨（細い線）
    // 和紙の球のペンダントの骨: 笠と同じ生成りで、わずかに濃い線（内側の灯りを受けて少し光る）。
    // 暗い色のままだと、明るい笠の上に黒い線が走って、提灯の骨組みだけが目立っていた
    set('f.shadeRib', color('#ddd5c4', 0.9, 0, { emissive: new THREE.Color('#ffe0b8'), emissiveIntensity: night ? 0.5 : 0.06 }));
    // 丸テーブルの脚: 白い内装では白い塗装の鉄、暗い内装では家具の鉄の色
    set('f.tableLeg', color(new THREE.Color(i.wall.color).getHSL({ h: 0, s: 0, l: 0 }).l > 0.7 ? '#e6e4df' : F.metal, 0.45, 0.35));
    set('f.carcass', color('#3b3b3b', 0.7, 0.1));
    // 天井の溝（間接照明・カーテンボックス）・壁と同じ色の収納の台輪: 天井の色の影。白い天井では黒い線にしない
    // （上限は今までの濃いグレー。暗い内装では今までどおり）
    set('int.shadowGap', color(shadeOf(i.ceiling.color, GAP_SHADE, '#3a3836'), 0.95));
    set('f.downlightRing', color('#f4f3f0', 0.4, 0.2));
    set('f.downlight', color('#fffaf0', 0.2, 0, { emissive: new THREE.Color('#fff1dc'), emissiveIntensity: night ? 14 : 1.2 }));
    // 主室（LDK）の器具は別の鍵（building.ts の MAIN_LAMP_SUFFIX）。夕景・夜は上と同じ材料、昼・朝は下で見えなくする
    set('f.downlightRing:main', color('#f4f3f0', 0.4, 0.2));
    set('f.downlight:main', color('#fffaf0', 0.2, 0, { emissive: new THREE.Color('#fff1dc'), emissiveIntensity: night ? 14 : 1.2 }));
    // 間接照明の光る帯（昼も、灯っていることが分かる明るさに）
    set('f.cove', color('#fff6e8', 0.3, 0, { emissive: new THREE.Color('#ffdcaa'), emissiveIntensity: night ? 18 : 1.6 }));
    // 間接照明が壁・床を照らす光: 加算で重ねる面。光源の側（UV の v = 1）から離れるほど弱くなる（v = 0 で消える）
    {
      const N = 32;
      const data = new Uint8Array(4 * N);
      for (let k = 0; k < N; k++) {
        const t = k / (N - 1);
        data.set([255, 255, 255, Math.round(255 * t * t)], k * 4);
      }
      const tex = new THREE.DataTexture(data, 1, N, THREE.RGBAFormat);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      set('f.coveGlow', new THREE.MeshBasicMaterial({ color: '#ffcf96', map: tex, transparent: true, opacity: night ? 0.5 : 0.14, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    }
    // ダウンライトが壁に落とす光（スカラップ）: 器具の真下から広がる、放物線の縁の光のだまり。壁の色に染めて加算で重ねる
    {
      const lamp = lampTint(i.lightKelvin);
      const wc = new THREE.Color(i.wall.color);
      const tint = new THREE.Color(lamp.r * (0.3 + 0.7 * wc.r), lamp.g * (0.3 + 0.7 * wc.g), lamp.b * (0.3 + 0.7 * wc.b));
      const scallop = () => new THREE.MeshBasicMaterial({ color: tint, map: scallopTexture(), transparent: true, opacity: night ? 0.62 : this.opts.evening ? 0.5 : 0.2, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      set('f.coveGlowScallop', scallop());
      set('f.coveGlowScallop:main', scallop());
    }
    set('f.chrome', color('#d9dadc', 0.15, 1));
    set('f.counter', M(F.counter));
    set('f.cabinet', M(F.cabinet));
    // 扉と扉の間の目地・手掛けの溝・台輪: 面材の色の影（面材より一段暗い）。黒で描くと、白い面材の上で線だけが浮いて見える
    // （御社のご提案: 事例02のキッチンは、白い面材に細い影の目地だけ。黒い面材なら今までどおり黒い線）
    set('f.joint', color(shadeOf(F.cabinet.color, JOINT_SHADE), 0.8));
    set('f.kick', color(shadeOf(F.cabinet.color, KICK_SHADE), 0.9));
    set('f.rug', M(F.rug));
    set('f.white', color('#f6f6f4', 0.15, 0, { envMapIntensity: 1 }));
    set('f.fridge', color('#e8e8e6', 0.25, 0.3));
    set('f.screen', color('#0c0d0f', 0.12, 0.2));
    set('f.bedding', M({ pattern: 'fabric', color: '#f4f2ee', roughness: 0.95 }));
    // ローテーブルの石の天板（明るいトラバーチン調。つやは抑えめ）
    set('f.stoneTop', M({ pattern: 'marble', color: '#e7e1d6', color2: '#c9bfae', roughness: 0.34, size: 1.6, tile: 1.6 }));
    // 掛け布・小さな置きクッション（生成りのウール。薄い布なので両面を描く）
    set('f.throw', M({ pattern: 'fabric', color: '#cfc4b0', roughness: 1, tile: 0.7 }, THREE.DoubleSide));
    set('f.curtain', M({ pattern: 'fabric', color: '#ebe6de', roughness: 1, tile: 1.2 }));
    set('f.leaf', color('#3f6b2e', 0.7));
    set('f.soil', color('#3a2b20', 1));
    set('f.pot', color('#e6e1d8', 0.6));
    set('f.lampShade', color('#f2ede3', 0.7, 0, { emissive: new THREE.Color('#ffd9a0'), emissiveIntensity: night ? 1.5 : 0.05 }));
    set('f.lamp', color('#fff4dd', 0.3, 0, { emissive: new THREE.Color('#ffe2b0'), emissiveIntensity: night ? 6 : 0.5 }));
    set('f.mirror', patchPlanarMirror(mirrorNoGlare(color('#dfe6ea', 0.02, 1))));
    set('f.water', new THREE.MeshPhysicalMaterial({ color: '#bcd8e0', roughness: 0.05, transmission: 0.0, transparent: true, opacity: 0.6 }));

    // 外構
    const L = e.landscape;
    // 地面の色は、テイストの指定より一段落として寒色へ少し寄せる（御社スタッフの外観パース: 地面は中間〜濃いグレーの一様な面。
    // 日なたの明るいコンクリート・砂利が画面の下 1/3 を白く占めると、建物が浮いて見える）
    const calm = (hex: string, k: number) => {
      const c = new THREE.Color(hex);
      const hsl = { h: 0, s: 0, l: 0 };
      c.getHSL(hsl, THREE.SRGBColorSpace);
      // 明るい色ほど大きく落とす（もともと濃い石・タイルはほぼそのまま）。彩度は 6 割に。
      // 上を向いた面は、空の光を壁の倍ほど受ける。壁と同じ明るさの色では、地面のほうがずっと明るく写る
      const l = hsl.l > 0.36 ? 0.36 + (hsl.l - 0.36) * k : hsl.l;
      c.setHSL(hsl.h, hsl.s * 0.6, l, THREE.SRGBColorSpace);
      return '#' + c.getHexString();
    };
    const calmSpec = (m: MatSpec, k: number): MatSpec => ({ ...m, color: calm(m.color, k), ...(m.color2 ? { color2: calm(m.color2, k) } : {}) });
    // 2026-12-22 局長の判断で実物（事例ライブラリ）に寄せた: 地面を塗り分ける。駐車場は白っぽい土間コン（12/18 邸）、
    // 残りの地面の砂利は黒〜グレーの割栗の色（5/18 邸）。以前は地面をどれも中間のグレーに落としていて、駐車場と砂利の区別が見えなかった。
    // 色を変えるだけで、模様の画像・形は足さない（目地は landscape.ts の細い面を数枚）。__NO_GROUND_PAINT で元の色
    const paint = groundPaintSpecs(L);
    set('l.ground', M(L.ground.pattern === 'grass' ? L.ground : (paint?.ground ?? calmSpec(L.ground, 0.28))));
    // 敷地の外は落ち着いた緑の地面（一面の舗装は駐車場のように見えるので避ける）。彩度を抑えて建物を主役に
    set('l.far', M({ pattern: 'grass', color: '#727a60', color2: '#838a70', tile: 3 }));
    // 想定の街並み（town.ts）: 主役を引き立てる淡い色（彩度・明暗差を抑える）。壁 5 色・屋根 3 色をばらつかせる
    // 街並み（想定の隣家）の見せ方。既定は「淡い量塊」: 壁・屋根・窓を、ほぼ同じ淡い色の塊で見せる
    // （御社スタッフの Twinmotion の外観: 隣家は白い箱。主役の家だけに色と素材がある。
    //  窓・玄関戸・屋根の色まで描き分けると、想定の家並みが主役と同じ濃さで並び、絵がうるさくなる）。
    // townLook = 'color' で、今までの色付きの家並み
    const massing = this.opts.townLook !== 'color';
    if (massing) {
      // 空より少し明るい程度の、青みのある淡いグレー（白すぎると、画面の端で主役より目立つ）
      set('l.nbWallA', color('#d3d7da', 0.95));
      set('l.nbWallB', color('#cdd2d6', 0.95));
      set('l.nbWallC', color('#c7ccd1', 0.95));
      set('l.nbWallD', color('#d1d4d5', 0.95));
      set('l.nbWallE', color('#c1c7cc', 0.95));
      set('l.nbRoofA', color('#b6bcc2', 0.85));
      set('l.nbRoofB', color('#bbc0c4', 0.85));
      set('l.nbRoofC', color('#b2b9c0', 0.8));
      set('l.nbRoof', color('#b4bac0', 0.85));
      // 窓は、壁よりわずかに沈んだ淡い青み（穴が開いていることだけ分かる）。枠・玄関戸・基礎は壁の色
      set('l.nbGlass', color('#b6c1cb', 0.5, 0, { envMapIntensity: 0.6 }));
      set('l.nbFrame', color('#cdd2d6', 0.8));
    } else {
      set('l.nbWallA', color('#cdc9c0', 0.95));
      set('l.nbWallB', color('#bfbab0', 0.95));
      set('l.nbWallC', color('#b3b0aa', 0.95));
      set('l.nbWallD', color('#c6bfb1', 0.95));
      set('l.nbWallE', color('#9a9995', 0.95));
      set('l.nbRoofA', color('#4b4d50', 0.7));
      set('l.nbRoofB', color('#5d564f', 0.75));
      set('l.nbRoofC', color('#6d7073', 0.5, 0.25));
      set('l.nbRoof', color('#45474a', 0.75));
      // 窓は空を映す暗いガラス、枠は白、玄関戸は濃い茶、基礎は明るいコンクリート色
      // （つやを強くしすぎると、太陽の映り込みが白い点になって、室内から見た隣家の窓に明かりの粒が並ぶ）
      set('l.nbGlass', color('#56636e', 0.26, 0.2, { envMapIntensity: 1.3 }));
      set('l.nbFrame', color('#d9d7d1', 0.6));
    }
    if (focusOn('townDetail')) {
      // 想定の隣家: 実際の住宅地にある外壁（塗り壁・サイディング）の、彩度の低い色。主役の家より目立たないよう、明るさの差は小さくする
      const wall = (pattern: 'stucco' | 'lapSiding', c1: string) => M({ pattern, color: c1, roughness: 0.94, normalStrength: 0.35 });
      set('l.nbWallA', wall('stucco', '#cfcbc3'));
      set('l.nbWallB', wall('lapSiding', '#bdb8ae'));
      set('l.nbWallC', wall('stucco', '#b4b0a8'));
      set('l.nbWallD', wall('lapSiding', '#c9c6c0'));
      set('l.nbWallE', wall('stucco', '#a3a19c'));
      set('l.nbRoofA', M({ pattern: 'slate', color: '#66686b', color2: '#5c5e61', roughness: 0.85 }));
      set('l.nbRoofB', M({ pattern: 'slate', color: '#706a64', color2: '#655f5a', roughness: 0.85 }));
      set('l.nbRoofC', M({ pattern: 'standingSeam', color: '#75787b', roughness: 0.6 }));
      set('l.nbRoof', M({ pattern: 'slate', color: '#66686b', color2: '#5c5e61', roughness: 0.85 }));
      set('l.nbGlass', color('#6a6f71', 0.16, 0.05, { envMapIntensity: 1 }));
      set('l.nbFrame', color('#8d8b87', 0.5, 0.2));
      set('l.nbTrim', color('#a5a29c', 0.7));
    }
    // 夕景・夜景では、街並みの窓の一部に明かりが点く（昼は普通のガラス）
    set('l.nbGlassLit', dusk ? color('#f1d7a6', 0.4, 0, { emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: night ? 0.9 : 0.6 }) : (this.map.get('l.nbGlass') as THREE.MeshStandardMaterial).clone());
    // 生垣の芯（葉のカードの奥に見える濃い緑のかたまり）
    // （淡い量塊の街並みでも、芯は葉より暗く: 芯だけ淡いと、淡い箱に濃い葉が点々と貼り付いた斑模様に見える）
    set('l.hedge', M({ pattern: 'grass', color: massing ? '#4c5f42' : '#34482c', color2: massing ? '#586c4d' : '#3f5634', tile: 1.2, roughness: 0.95 }));
    set('l.nbDoor', color(focusOn('townDetail') ? '#6e5f52' : massing ? '#c0c5c9' : '#4a4038', 0.6));
    set('l.nbBase', color(focusOn('townDetail') ? '#a9a7a2' : massing ? '#c5cace' : '#b9b6af', 0.92));
    // 区画の地面（砂利・土間・芝）と駐車場の舗装、道路の側溝
    // 淡い量塊の街並みでは、隣の区画の地面も、主役の敷地の地面と同じ中間のグレーにそろえる（区画ごとの明るい斑を作らない）
    set('l.nbLotA', M({ pattern: 'gravel', color: massing ? '#8f9193' : '#aba69c', color2: massing ? '#858789' : '#98948b' }));
    set('l.nbLotB', M({ pattern: 'gravel', color: massing ? '#898b8d' : '#a39f95', color2: massing ? '#808284' : '#918d84' }));
    set('l.nbLotC', M({ pattern: 'grass', color: massing ? '#8f987f' : '#7d8767', color2: massing ? '#99a189' : '#8c9474', tile: 3 }));
    set('l.nbPave', M({ pattern: 'plaster', color: massing ? '#868889' : '#b0ada7', roughness: 0.9, tile: 5 }));
    set('l.gutter', color(massing ? '#9a9b9a' : '#bdbab3', 0.9));
    set('l.nbCarLight', color(massing ? '#dfe1e3' : '#e9e9e6', 0.3, massing ? 0.1 : 0.3));
    set('l.nbCarDark', color(massing ? '#b4b8bc' : '#2c2e31', 0.3, massing ? 0.1 : 0.4));
    set('l.nbCarGrey', color(massing ? '#c9ccd0' : '#8c8f93', 0.3, massing ? 0.1 : 0.5));
    // 道路: 淡い量塊の街並みでは、アスファルトを一段明るく・線を控えめに（画面の下 1/3 を濃い帯と白い線が占めない）
    set('l.road', M({ pattern: 'asphalt', color: massing ? '#6a6c6f' : '#4a4b4d', tile: 6 }));
    set('l.curb', color(massing ? '#9b9c9b' : '#b8b6b0', 0.9));
    // 道路の白線（OpenStreetMap の街路用）
    set('l.roadLine', color(massing ? '#b9babb' : '#e8e6e0', 0.8));
    // 駐車場の土間コンクリート: 金ごて仕上げの一様な面（型枠の割り・セパ穴は壁のもの。床には出ない）
    set('l.driveway', M(L.driveway.pattern === 'concrete' ? { ...(paint?.driveway ?? calmSpec(L.driveway, 0.28)), pattern: 'plaster', tile: 5, normalStrength: 0.12 } : calmSpec(L.driveway, 0.28)));
    set('l.drivewayJoint', color('#9a9892', 0.95));
    // 図面の位置に置く車（planCar3d.ts）: 落ち着いた濃いグレーの塗装。街並みの白い車とは別の色で、建物より目立たせない
    set('l.planCar', color('#5c6064', 0.48, 0.2));
    set('l.approach', M(calmSpec(L.approach, 0.5)));
    set('l.porch', M(L.approach));
    // 塀のブロックはグレーに塗る（施工写真）。木ルーバーは黄味を抑えた落ち着いた茶（ウリンや塗装のアコヤ）
    set('l.block', M({ pattern: 'plaster', color: '#a9a6a0', color2: '#9e9b95', roughness: 0.92, normalStrength: 0.2 }));
    // 高低差の処理: RC 擁壁（打放しの明るいグレー）、石積み（間知ブロックの暗い灰褐色）
    set('l.retain', M({ pattern: 'plaster', color: '#b6b3ab', color2: '#a7a49c', roughness: 0.9, normalStrength: 0.25 }));
    set('l.stone', M({ pattern: 'plaster', color: '#8d877c', color2: '#7a756b', roughness: 0.95, normalStrength: 0.45, tile: 0.6 }));
    set('l.fenceWood', M({ pattern: 'wood', color: '#7a6350', color2: '#64503f', roughness: 0.75 }));
    // 庭を囲む白い塗り壁の塀と、その笠木（薄いグレーの金物）
    set('l.gardenWall', M({ pattern: 'plaster', color: '#e7e5e0', color2: '#deddd7', roughness: 0.94, normalStrength: 0.18 }));
    set('l.gardenWallCap', color('#b9b8b4', 0.6, 0.2));
    // 庭のウッドデッキ（ハードウッドの板。少し灰色がかった茶）と、庭の芝
    // （タイル・モルタル・石の床のテイストでは、庭のデッキも LDK の床と同じ素材のテラスにする）
    set('l.deck', M(outFloor ?? { pattern: 'woodFloor', color: '#8a7460', color2: '#786452', roughness: 0.8 }));
    set('l.lawn', M({ pattern: 'grass', color: '#647648', color2: '#73855a', tile: 2 }));
    // 幹・枝: 灰色がかった樹皮（アオダモ・ヤマボウシの株立ち。赤茶色だと枝が太く重く見える）
    set('l.trunk', color('#6f675d', 0.9));
    set('l.leaf', color('#4d7a33', 0.75));
    set('l.leafDark', color('#3a5f2a', 0.8));
    set('l.leafLight', color('#6a9444', 0.75));
    // 葉は光を透かす: 影の側の葉も、葉の色でうっすら明るい（逆光の葉が黒い塊にならない）。
    // 葉の絵そのものを弱く光らせて近似する（昼 0.22・夕 0.1・夜はほぼ 0）
    const leafGlow = night ? 0.01 : this.opts.evening ? 0.1 : 0.22;
    const leafOf = (map: THREE.Texture, roughness: number) =>
      new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide, roughness, emissive: new THREE.Color('#ffffff'), emissiveMap: map, emissiveIntensity: leafGlow });
    const leafMat = (c1: string, c2: string, seed: number) => leafOf(leafCardTexture(c1, c2, seed), 0.7);
    set('l.leafCard', leafMat('#5f8a3c', '#9dbb5c', 3));
    set('l.leafSpray', leafOf(leafSprayTexture('#5e8c3a', '#a9c766', 5), 0.65));
    set('l.leafCardDark', leafMat('#3f6630', '#6f9448', 7));
    // 街並みの庭木（少し明るく黄味のある葉。主役の植栽より淡く）
    set('l.leafCardSoft', leafMat('#6f9450', '#a6c078', 11));
    if (focusOn('realPlants')) {
      // 形で作る葉（plants3d.ts）。表は少しつやがあり、逆光では葉の色でうっすら透ける
      const real = (light: string, dark: string, seed: number) => {
        const map = leafAtlasTexture(light, dark, seed);
        return new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: 0.78, emissive: new THREE.Color('#ffffff'), emissiveMap: map, emissiveIntensity: leafGlow * 0.55 });
      };
      // 札で描く遠くの木も、同じ落ち着いた緑・小さな葉にそろえる
      const far = (c1: string, c2: string, seed: number) => leafOf(leafCardTexture(c1, c2, seed, 0.05), 0.85);
      set('l.leafCard', far('#7f9162', '#a7b383', 3));
      set('l.leafCardSoft', far('#869668', '#b0ba8d', 11));
      set('l.leafCardDark', far('#62774d', '#8b9a6c', 7));
      set('l.leafTree', real('#8a9c5c', '#4a5f37', 5));
      set('l.leafTown', real('#839460', '#46583a', 9));
      set('l.leafLow', real('#6c8350', '#33472c', 7));
      set('l.leafGrass', real('#6f8452', '#3d5232', 11));
    }
    set('l.soilDark', color('#4a3b2f', 0.95));
    // 木の足もとの景石（グレー〜濃いグレーの自然石。塗り壁のグレーより一段暗く、青みを持たせない）
    set('l.rock', M({ pattern: 'plaster', color: '#7e7c77', color2: '#5f5d59', roughness: 0.96, normalStrength: 0.55, tile: 0.5 }));
    // 外構に置く物（車・BBQ・物置・ポスト・庭園灯）
    set('x.carBody', color('#3a3c40', 0.35, 0.6));
    set('x.carGlass', color('#1d2328', 0.1, 0.4));
    set('x.tire', color('#141414', 0.9));
    set('x.carLamp', color('#c9ced2', 0.15, 0.3));
    set('x.carTail', color('#6a1512', 0.25, 0.1));
    set('x.steel', color('#9a9c9e', 0.35, 0.8));
    applyThinLineFade(this.get('ext.drip'), 0.02, wall.color);
    for (const k of GROUND_MIX_KEYS) applyGroundMix(this.get(k));
    set('x.steelDark', color('#2b2d30', 0.55, 0.4));
    set('x.shed', color('#8d9094', 0.6, 0.3));
    set('x.shedRoof', color('#3f4246', 0.6, 0.3));
    set('x.lamp', color('#fff2d6', 0.3, 0, { emissive: new THREE.Color('#ffe2b0'), emissiveIntensity: night ? 4 : 0.3 }));

    for (const [k, m] of this.map) {
      m.name = k;
      // 室内は空からの環境光が壁で遮られるため弱める（窓からの日射と室内照明で照らす）
      if ((k.startsWith('int.') || k.startsWith('f.')) && 'envMapIntensity' in m && !m.userData.isGlass) {
        (m as THREE.MeshStandardMaterial).envMapIntensity = k === 'f.chrome' || k === 'f.mirror' ? 0.8 : k.startsWith('int.') && /floor|Floor|tatami/.test(k) ? 0.55 : 0.4;
      }
    }
    // 白模型（スタディ模型）: ガラス以外を白いクレイに。外構は淡いグレー、植栽の葉はそのまま
    if (this.opts.clay) {
      // 線を重ねるため面を少し奥へ（polygonOffset）
      const clayM = color('#edebe6', 0.92, 0, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      const clayGround = color('#d6d3cd', 1);
      const clayRoad = color('#c9c6c0', 1);
      const hidden = new THREE.MeshBasicMaterial({ visible: false });
      for (const [k, m] of [...this.map]) {
        if ((m as THREE.Material).userData?.isGlass) continue;
        if (k.startsWith('l.leaf') || k === 'l.trunk') continue;
        // 光の帯（加算の薄い面）は白模型では出さない
        if (k.startsWith('f.coveGlow')) {
          this.map.set(k, hidden);
          continue;
        }
        if (k === 'l.road' || k === 'l.curb') this.map.set(k, clayRoad);
        else if (k.startsWith('l.')) this.map.set(k, clayGround);
        else if (k === 'cut.north' || k === 'cut.figure' || k === 'int.shadowGap') this.map.set(k, color('#55575b', 0.9));
        else this.map.set(k, clayM);
      }
    }
    // 昼・朝は、主室（LDK）の天井の器具と、その光が壁に落ちる形を見せない（御社のご提案パース: 昼の LDK の天井は器具 0。
    // 天井が 1 枚の面に見える）。夕景・夜は灯す。廊下・水まわり・個室の器具（添え字なし）はいつも見せる
    if (!dusk) {
      const off = new THREE.MeshBasicMaterial({ visible: false });
      // 2026-12-22 局長の判断で実物に寄せた: 御社の建った家は、昼の写真でもダウンライトが写る 15/18（2〜4 灯を寄せる）。
      // 昼も器具（小さな丸）だけは見せ、壁に落ちる光の形は夕景・夜だけ。光源は足さない（形と発光色だけ）。__NO_DAY_LAMPS で元どおり全部隠す
      const dayLamps = dayLampsShown(this.int) && !this.opts.clay;
      for (const k of MAIN_LAMP_KEYS) if (!dayLamps || k.startsWith('f.coveGlowScallop')) this.map.set(k, off);
    }
    // 部屋の映り込み（床・天板・ガラスに、窓と照明が映る）を、標準・物理マテリアルすべてに足す
    // 内装・家具の素材には、室内の拡散光の倍率も掛かるようにする（白模型は、内外で同じ素材を使うので掛けない）
    for (const [k, m] of this.map) patchRoomProbe(m, !this.opts.clay && isIndoorKey(k));
    patchRoomProbe(this.fallback);
  }
}
