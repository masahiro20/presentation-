/**
 * 室内の戸の仕上げ（戸 1 枚ごと。Opening.finish）の、3D の形と素材。
 *
 *   クロスになじむ戸（blend）  壁と同じ色のフラットな 1 枚。枠を見せず、輪郭は細い影と引手だけ
 *   木の戸（wood）            造作・家具と同じ木のフラットな 1 枚（木目は縦）
 *   ガラスの戸（glass）       細い框（30mm）＋透明ガラス。向こうの部屋が見え、光が通る（ガラスは影を落とさない）
 *   すりガラスの戸（frosted） 細い框＋乳白のガラス。光は通し、向こうは気配だけ（夜は明かりがにじむ）
 *
 * 仕上げは戸の種類（開き戸・引戸）と独立。building.ts は、戸の板と引手を作る所でここを呼ぶだけ。
 * 仕上げを選んでいない戸（テイストの決まり）は building.ts の今の作りのままで、ここは通らない。
 * どの戸に付けられるか・まとめて変える範囲などモデル側の決まりは core/doorFinish.ts。
 */
import * as THREE from 'three';
import type { DoorFinish } from '../core/types';
import type { ExteriorStyle, InteriorStyle } from '../styles/presets';
import type { MatSpec } from '../styles/textures';
import type { MeshBuilder } from './meshBuilder';

/**
 * 素材の鍵。板と框は 'int.door…' で始める（3D で戸をクリックして選ぶときの見分け = editTool3d の WALL_KEYS が int.door\w* を戸とみなす）。
 * ガラスは窓と同じ鍵（'ext.glass…' は影を落とさず、写真仕上げ・書き出しでも透過の素材として扱われる）。
 * すりガラスは戸のための素材: 窓の型ガラス（'ext.glassFrosted'。外から中を見せないので、ほぼ不透明）を戸に使うと、
 * 白い板に見えてガラスに見えなかった。戸は向こうの気配が分かるくらいの乳白にする
 */
export const DOOR_FINISH_KEYS = {
  blend: 'int.doorBlend',
  wood: 'int.doorWood',
  frame: 'int.doorFrame',
  pull: 'f.doorPull',
  glass: 'ext.glass',
  frosted: 'ext.glassDoorFrosted',
} as const;

/** 框の見付け（縦框・上框 30mm、下框 60mm）。仕上げを選んでいない LDK の入口のガラス戸（building.ts）と同じ割り */
const STILE = 0.03;
/** 幅の広い戸のガラスを割る中桟（見付け 20mm）。1 枚のガラスは幅 900 まで */
const MULLION = 0.02;
const PANE_MAX = 0.9;

/**
 * 木の戸の木: 家全体の戸に木の商品を選んであればその木（コーディネートの「建具」・「室内ドアの色 = 木目」）。
 * 選んでいなければ、造作・家具と同じ木（御社のご提案: 木のテイストの戸は、造作と同じ木のフルハイト。1 邸 1 樹種）
 */
export function doorWoodSpec(i: InteriorStyle, doorColor?: string): MatSpec {
  if (doorColor === 'preset' && i.door.pattern === 'wood') return i.door;
  if (doorColor === 'wood') return { pattern: 'wood', color: '#b89572', color2: '#a2805d', roughness: 0.55 };
  return { ...i.furniture.wood, pattern: 'wood', roughness: 0.55 };
}

/**
 * ガラスの戸の框: サッシと同じ色の細い金物（既定のテイストは黒）。
 * 木の見切りのテイスト（白い塗り壁 × オーク）は、黒い線を室内に立てないので、造作と同じ木の框（室内窓の木の枠と同じ決まり）
 */
export function doorFrameSpec(e: ExteriorStyle, i: InteriorStyle): MatSpec {
  if (i.vocab?.woodTrim) return { ...i.furniture.wood, pattern: 'wood', roughness: 0.55 };
  return { pattern: 'paint', color: e.frame.color, roughness: 0.45, metalness: 0.2 };
}

/** 素材の登録（materials.ts の rebuild から 1 行で呼ぶ）。make = MatSpec から素材を作る関数（木目を縦に流す指定はここで付ける） */
export function registerDoorFinishMaterials(
  set: (key: string, m: THREE.Material) => void,
  make: (s: MatSpec) => THREE.Material,
  e: ExteriorStyle,
  i: InteriorStyle,
  doorColor?: string,
  night = false,
): void {
  const vgrain = (s: MatSpec): MatSpec => (s.pattern === 'wood' ? { ...s, grainV: true } : s);
  // クロスになじむ戸: 家全体の戸の色を別の色にしてあっても、この戸は壁と同じ色
  set(DOOR_FINISH_KEYS.blend, make({ pattern: 'paint', color: i.wall.color, roughness: 0.6 }));
  set(DOOR_FINISH_KEYS.wood, make(vgrain(doorWoodSpec(i, doorColor))));
  set(DOOR_FINISH_KEYS.frame, make(vgrain(doorFrameSpec(e, i))));
  // ガラスの戸の引手・把手: 框の上に付くので、框と見分けられる色にする（黒い框にはステンレス色、木・明るい框には黒）。
  // 引手を框と同じ暗い色にすると、同化して引手が無いように見えた
  const frameL = new THREE.Color(doorFrameSpec(e, i).color).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).l;
  set(DOOR_FINISH_KEYS.pull, make(frameL < 0.35 ? { pattern: 'paint', color: '#c9cbcd', roughness: 0.3, metalness: 0.7 } : { pattern: 'paint', color: '#262626', roughness: 0.4, metalness: 0.6 }));
  // すりガラスの戸: 乳白の半透明。夜は向こうの部屋の明かりがにじむ（光る板にはしない）。
  // 板の表と裏の 2 面が重なって見えるので、1 面の濃さは控えめに。室内の戸なので、空の映り込みは弱く（白くかすんで板に見える）
  const frosted = new THREE.MeshPhysicalMaterial({
    color: night ? '#fff3df' : '#e3e9ec',
    roughness: 0.45,
    envMapIntensity: 0.2,
    transparent: true,
    opacity: night ? 0.55 : 0.3,
    emissive: night ? '#ffd9a0' : '#000000',
    emissiveIntensity: night ? 0.2 : 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  frosted.userData.isGlass = true;
  set(DOOR_FINISH_KEYS.frosted, frosted);
}

const X = () => new THREE.Vector3(1, 0, 0);
const at = (c: THREE.Vector3, dx: number, dy: number, dz = 0) => c.clone().add(new THREE.Vector3(dx, dy, dz));

/**
 * 戸の板を作る。座標は戸の部品の局所（+X = 板の幅の向き、+Y = 上、Z = 厚み）。center = 板の下端の中心。
 * len = 幅、hgt = 高さ、th = 厚み（m）
 */
export function finishLeaf(m: MeshBuilder, finish: DoorFinish, center: THREE.Vector3, len: number, hgt: number, th: number): void {
  if (finish === 'blend' || finish === 'wood') {
    m.box(finish === 'blend' ? DOOR_FINISH_KEYS.blend : DOOR_FINISH_KEYS.wood, center, X(), len, hgt, th);
    return;
  }
  const fk = DOOR_FINISH_KEYS.frame;
  const gk = finish === 'frosted' ? DOOR_FINISH_KEYS.frosted : DOOR_FINISH_KEYS.glass;
  // 框: 縦 2 本・下（60）・上（30）
  m.box(fk, at(center, -len / 2 + STILE / 2, 0), X(), STILE, hgt, th);
  m.box(fk, at(center, len / 2 - STILE / 2, 0), X(), STILE, hgt, th);
  const inner = len - STILE * 2;
  m.box(fk, center.clone(), X(), inner, STILE * 2, th);
  m.box(fk, at(center, 0, hgt - STILE), X(), inner, STILE, th);
  // 幅の広い戸は、中桟で等分する（1 枚の大きなガラスにしない）
  const panes = Math.max(1, Math.ceil((inner - 1e-6) / PANE_MAX));
  for (let k = 1; k < panes; k++) m.box(fk, at(center, -inner / 2 + (inner * k) / panes, STILE * 2), X(), MULLION, hgt - STILE * 3, th * 0.8);
  m.box(gk, at(center, 0, STILE * 2), X(), inner, hgt - STILE * 3, 0.006);
}

/**
 * 引手・把手。戻り値 false = ここでは作らない（building.ts の、仕様のレバーハンドルをそのまま付ける）。
 *
 * - 引戸: 戸先の細い縦の掘り込み（幅 12・長さ 350 の暗い線）を両面に。板の戸は戸先から 50、ガラスの戸は框の上。
 *   出っ張らないので、壁に沿って引いても当たらない
 * - 開き戸のガラスの戸: 戸先の框に、細い縦のバー（長さ 360）を両面に。レバーハンドルはガラスの上に浮くので付けない
 * - 開き戸の板の戸（クロスになじむ・木）: 仕様のレバーハンドル（false を返す）
 *
 * x = 戸先の端の X（局所）、inward = 戸先から板の内側へ向かう向き（+1 か −1）、y = 床の高さ、th = 板の厚み
 */
export function finishPull(m: MeshBuilder, finish: DoorFinish | undefined, kind: 'swing' | 'slide', p: { x: number; inward: 1 | -1; y: number; th: number; z?: number }): boolean {
  const z0 = p.z ?? 0;
  if (!finish) return false;
  const glassy = finish === 'glass' || finish === 'frosted';
  if (kind === 'slide') {
    const px = p.x + p.inward * (glassy ? STILE / 2 : 0.05);
    // ガラスの戸は框の上の細い金物（框と見分けられる色）。板の戸は暗い掘り込み
    for (const sg of [1, -1]) m.box(glassy ? DOOR_FINISH_KEYS.pull : 'f.handle', new THREE.Vector3(px, p.y + 0.85, z0 + sg * (p.th / 2 + (glassy ? 0.002 : 0.001))), X(), 0.012, 0.35, glassy ? 0.004 : 0.002);
    return true;
  }
  if (!glassy) return false;
  const px = p.x + p.inward * (STILE / 2);
  for (const sg of [1, -1]) {
    m.box(DOOR_FINISH_KEYS.pull, new THREE.Vector3(px, p.y + 0.86, z0 + sg * (p.th / 2 + 0.034)), X(), 0.014, 0.36, 0.014);
    for (const dy of [0.9, 1.17]) m.box(DOOR_FINISH_KEYS.pull, new THREE.Vector3(px, p.y + dy, z0 + sg * (p.th / 2 + 0.014)), X(), 0.01, 0.01, 0.028);
  }
  return true;
}

/**
 * 引戸の板の幅（m）。width = 開口の幅。
 * 板の戸（クロスになじむ・木）は、開口より左右 15mm ずつ大きくして壁に重ねる（閉めたとき、戸と開口の小口のすき間から
 * 向こうの部屋が見えないように。枠を見せない納まりでは、すき間を隠す枠が無い）。
 * 仕上げを選んでいない戸・ガラスの戸は今までどおり（開口 − 10mm）
 */
export function slideLeafWidth(finish: DoorFinish | undefined, width: number): number {
  return finish === 'blend' || finish === 'wood' ? width + 0.03 : width - 0.01;
}

/**
 * 引戸を何枚に割って描くか。幅 1.2m 以上は 0.9m ほどの板の引き違い（2〜4 枚）。それより狭い戸・クロスになじむ戸（枚数を見せない納まり）は 1 枚。
 * __NO_WIDE_SLIDE_SPLIT で切る（以前の、幅いっぱいの 1 枚）
 */
export function slidePanels(finish: DoorFinish | undefined, width: number): number {
  if (width < 1.2 || finish === 'blend' || (globalThis as { __NO_WIDE_SLIDE_SPLIT?: boolean }).__NO_WIDE_SLIDE_SPLIT) return 1;
  return Math.max(2, Math.min(4, Math.round(width / 0.9)));
}

/**
 * 開口の小口（壁の厚みの面）の素材。クロスになじむ戸は、枠付きの仕様（小口が枠の色）でも壁と同じ仕上げにする
 * （枠の箱だけ消しても、小口が枠の色のままだと戸の脇に縦の線が立つ）。それ以外は、その壁の決まり（fallback）のまま
 */
export function jambKeyFor(o: { finish?: DoorFinish; kind: string } | undefined, exterior: boolean, fallback: string): string {
  return !exterior && o?.finish === 'blend' && (o.kind === 'door' || o.kind === 'sliding') ? 'int.wall' : fallback;
}
