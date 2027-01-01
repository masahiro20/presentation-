/**
 * 3D ビューア（リアルタイム PBR + 影 + アンビエントオクルージョン）
 */
import { fitCasterBox } from '../sunstudy/shadowFit';
import * as THREE from 'three';
import { CUBE_FACES } from './panorama';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ORBIT_RULES, OrbitGuide, ROOM_LOOK, allowedFraction, awayFromWalls, behindCrown, crownBox, faceClear, largestPlaneShare, lookAllowed, backLift, boxInView, canLand, groundLookStop, centerOn, fitView, lookPitch, passLanding, scopeFor, stayOutside, wheelMove, zoomAim, zoomClear, type OrbitScope } from './orbitRules';
import { PivotMark } from './pivotMark';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { captureScale } from './captureScale';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { roomFloorOffsetMm, type BuildingModel, type Room } from '../core/types';
import { buildBuilding, buildSectionFigures, buildSectionRoofBand, CUT_HEIGHT, MM, type BuildingMeta, type DoorInfo, type RoomInfo } from './building';
import { MeshBuilder, topClip, verticalClip } from './meshBuilder';
import { cutGround } from './basementCut';
import { buildRoofs, type RoofInfo } from './roof';
import { paintWalls } from './wallPaint3d';
import { buildFacadeLattices, exteriorForFacade, paintFacade } from './facadeZones3d';
import { accentHintsOf, buildFurniture, setKitchenFinish, setFurnitureLighting, setFurnitureVocab, type LightPoint, type Footprint } from './furniture';
import { contactShadows } from './contactShadow';
import { placeModels } from './models';
import { LoadGate } from './loadGate';
import { distantTreeBand, outsideDistantBand } from './distant';
import type { TownTree } from './town';
import { clearMorning, hdriScreenTexture, loadHdri, smallMoon, type Hdri, type SkyMode } from './hdri';
import { retitleSection } from './sectionCut';
import { eaveCorners, exteriorFacts, extPickOn, gardenSpots, roofFaces, type ExteriorFacts, type ExteriorPick } from './exteriorPick';
import { exteriorShots, sectionShots, interiorShots, PausableRun, SHOT_PAUSE, facadeWindows, portraitFov, type Shot, type ShotPickProbe } from './shots';
import { applyShotPatches, declinedShotKey, planShotRepairs, recordShotRepairs, shotProbeOf, type ShotRepairPlan } from './shotRepair';
import { isRepairDeclined } from '../core/repairLog';
import type { RepairRecord } from '../core/repair';
import { resetShotCost, shotCost, withBoxes, type FrameBox } from './shotFrame';
import { keyedRay, shotRayParts } from './shotRay';
import { bakeWorldTriangles, buildOccluder, externalHasVisibleMesh, occluderFromTriangles } from '../sun/analysis';
import { stepSolidsOf } from './exteriorSteps3d';
import { focusOn } from '../core/focusSwitches';
import { partsKey, takeParts } from './keepParts';
import { buildLandscape, planExteriorOf, type SiteInfo, type LandscapePlan } from './landscape';
import { hiddenForCut, rootedOverBasement } from './plantSpace';
import { buildExteriorLights, windowPortals, type WindowPortal } from './interiorLights';
import { ShaderGate, shaderGateOff } from './shaderGate';
import { StillFrame, stillStepsOff } from './stillFrame';
import { keepShadowDue } from './keepShadowDue';
export { keepShadowDue } from './keepShadowDue';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { MaterialRegistry, deepEavesWood, lampTint } from './materials';
import { roomProbeUniforms } from './roomProbe';
import { SceneLight } from '../light/sceneLight';
import { beginPlanarMirror, endPlanarMirror } from './planarMirror';
import { pointInPolygon } from '../core/geometry';
import { roomsUnderSky } from '../core/courtyard';
import { labelNotes, noteKind } from '../core/planNotes';
import { layoutPlanLabels, pickNorthCorner, sightBlockedByBox, measurePlanLabel, planLabelCanvas, planLabelSpecs, planLookClean, planTextLabels, roomSpanAt, PLAN_LABEL_UNIT, type PlanLabelItem, type PlanLabelSpec } from './planLabels';
import { makeNeutralEnvTexture, makeSkyTexture } from './sky';
import { exteriorById, interiorById, type DesignOptions, type ExteriorStyle } from '../styles/presets';
import { exteriorFor, interiorFor, stairBuildOf, stairStringerOf, woodTrimOf } from '../coordinate/catalog';
import { photoTexturesSettled, preloadPhotoTextures } from '../styles/photoTextures';
import { clearMaterialCache } from '../styles/textures';
import { resolveSpec } from '../styles/spec';

/** 建築パース用カメラ: レンズシフトで縦線を垂直に保つ */
/** 暗い色か（キッチンの扉の色でレンジフードをシルバー／ブラックに振り分ける） */
/**
 * 軒天を木の板にするか: 軒の出が 600 以上で、軒天の仕上げを選んでいないとき（御社の外観: 深い軒の軒天は木。
 * 軒 100 の箱型は、外壁と同じ色の塗りのまま。選んだ仕上げがあればそれを使う）
 */
function soffitWoodOf(design: DesignOptions): boolean {
  return deepEavesWood(design.eaves ?? exteriorFor(design).roof.eaves, !!design.finishes?.soffit);
}

/** 最初の 3D を作るときの材料一式 */
export function firstRegistry(design: DesignOptions): MaterialRegistry {
  return new MaterialRegistry(exteriorFor(design), interiorFor(design), { night: design.timeOfDay === 'night', evening: design.timeOfDay === 'evening', clay: design.clay, townLook: design.townLook, soffitWood: soffitWoodOf(design), accentChosen: design.finishes?.accent });
}

function isDarkColor(hex: string): boolean {
  const c = new THREE.Color(hex);
  // 御社の事例: グレーの扉はフードも黒。明るいグレージュ（モルタライト）・白系の扉は、ステンレス・白のフード
  // （事例37の提案パース: グレージュのアイランドに白いフード。以前はモルタライトも「暗い色」に入り、黒いフードになっていた）
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.3;
}

/** キッチンの仕上げ: dark = 濃い色の扉、black = 真っ黒に近い扉（フードも黒にする。御社の建った家は、濃いグレーの面材でも銀のフード 9/14） */
function kitchenFinishOf(hex: string): { dark: boolean; black: boolean } {
  const c = new THREE.Color(hex);
  return { dark: isDarkColor(hex), black: 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.02 };
}

/**
 * 壁の色に合わせた、床 → 天井への照り返しの倍率: 壁の明るさ（線形の輝度）0.4 以下は grey、0.65 以上は white、間はなめらかにつなぐ
 */
export function wallToneBounce(wallHex: string, white: number, grey: number): number {
  const c = new THREE.Color(wallHex);
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const t = Math.min(1, Math.max(0, (lum - 0.4) / 0.25));
  return grey + (white - grey) * t * t * (3 - 2 * t);
}

/** 窓からの空の光（面の光）: 同時に使う数・窓の明るさ（輝度）／昼の室内の補助光（部屋の真ん中の点の光）の強さ */
/** 窓からの空の光（面の光）を同時に使う数（数を変えるとシェーダーを作り直すので固定） */
const PORTAL_MAX = 4;

/**
 * 絵づくりの値（光の配分・にじみ・階調）。1 か所にまとめて、点検のときは実行中に差し替えて見比べられるようにする
 * （viewer.look を書き換えて applyLook()）
 */
/** 外観の昼の光を、晴れの日に寄せるか（点検用の切り替え __NO_SUNNY で薄曇りに戻す） */
const SUNNY = !(globalThis as { __NO_SUNNY?: boolean }).__NO_SUNNY;

export const DEFAULT_LOOK = {
  /**
   * 室内（昼・仕上げ表示）の均一な光の倍率: 空の拡散光・床の照り返し・無地の環境光。
   * 照り返し（天井を照らす）は 0.18 → 0.28（2026-11-15）: 床を明るくした後も、天井だけが壁より暗く沈んでいた
   * （御社スタッフの Twinmotion の仕上げは、天井が壁より明るい。同じ立ち位置で測って、天井 165 → 178・Twinmotion 197。
   * 0.45 まで上げると数字は合うが、壁と天井の明るさの差が無くなって面が溶けるので、間を取った）
   */
  hemi: 0.22,
  bounce: 0.28,
  env: 0.32,
  /**
   * グレー〜濃い壁の内装（壁の明るさ 0.4 以下）での、床 → 天井への照り返しの倍率。白い壁（0.65 以上）は bounce のまま、間はなめらかにつなぐ。
   * 2026-12-22: 御社の建った家の写真では、グレーの壁の家は天井も壁と同じ調子か少し暗い。ツールは壁と同じ色の天井が
   * 照り返しで白く飛び（天井 235・壁 135）、「天井は壁と同じ色」に見えなかった。__NO_CEILING_TONE で元の配分
   */
  bounceGrey: 0.16,
  /**
   * 窓の明るさ（面の光の輝度）・室内側へ出す距離 (m)・下へ傾ける量。
   * 傾けると、窓の脇の壁に光の境目が斜めの線で出るので 0 にしている
   */
  portalL: 3.4,
  portalInset: 0.1,
  portalTilt: 0,
  /** 昼の室内の補助光（部屋の真ん中の点の光） */
  dayFill: 0.15,
  /**
   * 昼の室内の、上からの拡散光（床・天板・畳・座面を照らす）。空の明るさ（昼 = 1）に掛けて足す。
   * 室内の均一な光は「床 → 天井への照り返し」だけを強く入れていたので、壁と天井は明るいのに床だけが暗く濃く写っていた
   * （御社スタッフの Twinmotion の仕上げは、床が壁の 8 割ほどの明るさ。ツールは 6 割だった）。
   * 窓から入った空の光と、天井・壁からの照り返しが床に届く分を、上からの光で足す
   */
  floorFill: 0.95,
  /** 天井への照り返しを、床の色でどれだけ染めるか（オークの床なら天井がわずかに暖かくなる） */
  bounceTint: 0.3,
  /** 夕景・夜の室内: ダウンライト（下向きの光）の強さ・床からの照り返し（天井と壁の上を照らす） */
  lampSpot: 11,
  nightBounce: 0.5,
  /**
   * 室内の露出を壁の明るさに合わせる強さ（0 = 合わせない）。濃い壁の部屋は、カメラと同じように露出を上げる:
   * 均一な光を減らしたぶん、濃いグレーの壁の家は真っ暗になる。上げると窓の外は白く飛ぶが、写真の内観もそうなる
   */
  autoExposure: 0.3,
  /** 室内（昼）の露出の底上げ: 均一な光を減らしたぶん、白い壁がグレーに沈んで見えないように */
  interiorBoost: 1.22,
  /** 焼いた光の室内の、窓の外の露出（外観は 0.92。大きいほど窓の外が白い） */
  bakedExposure: 1.9,
  /** 焼いた光の室内の、日だまりの明るさの上限（外観の日差しを 1 とした倍率） */
  bakedSun: 1.7,
  /** 階調を AgX にしたときの、外観の露出の倍率（中間の明暗・彩度は light/bakedShader.ts の AGX_LOOK） */
  agxExterior: 1.35,
  /** 焼いた光の室内の、光のにじみの倍率 */
  bakedBloom: 0.5,
  /** 光のにじみ: 強さ・広がり・にじみ始める明るさ */
  bloom: 0.13,
  bloomRadius: 0.62,
  bloomThreshold: 1.2,
  /** 仕上げの階調: 周辺減光・中間の明暗・彩度 */
  vignette: 0.14,
  contrast: 0.12,
  saturation: 1.03,
  /** 部屋の映り込みの強さ */
  probeGain: 1,
  /**
   * 屋外（昼・朝）の光の配分: 日差し・空の拡散光・地面からの照り返し・環境光の倍率と、露出の倍率。
   * 2026-11-15: 日差し 1.25 → 0.85、空の拡散光 0.5 → 2.2、環境光 0.7 → 1.0、露出 1 → 0.92。
   * 以前は日なたと日陰の差が 4.5 倍あり、日の当たる地面と外壁が白く飛び、空だけが濃い青に沈む「真夏の正午」の絵だった。
   * 御社スタッフの Twinmotion の外観は、薄曇りのやわらかい光（日なたと日陰の差が小さく、空は明るく、地面は中間のグレー）
   * 2026-12-22: 局長の判断で、建った家の写真（事例ライブラリ。外観は晴れの日の光が大半）に寄せて、日差しを少し戻した
   * （日差し 0.85 → 1.1、空の拡散光 2.2 → 1.6、空のかすみ 0.4 → 0.3）。影の形ははっきり、日陰は沈ませない（真夏の正午には戻さない）。
   * 点検用の切り替え globalThis.__NO_SUNNY で元の薄曇り
   */
  extSun: SUNNY ? 1.1 : 0.85,
  extHemi: SUNNY ? 1.6 : 2.2,
  extBounce: 0.3,
  extEnv: 1.0,
  extExposure: 0.92,
  /** 昼の実写の空の明るさの倍率（空の中央値を合わせる目標に掛ける） */
  skyGain: 1.45,
  /** 昼の実写の空の色の倍率（赤・緑・青）。青い所ほど強く掛かる（雲の白は白のまま、空の濃い青だけ水色へ） */
  skyTint: [0.64, 0.94, 1.03] as [number, number, number],
  /**
   * 昼の空のかすみ: 空の写真を、明るい水色へこの割合だけ寄せる（濃い青は明るい水色に、雲の白はやわらかく）。
   * 御社スタッフの外観パースの空は、薄くかすんだ明るい水色で、雲の輪郭がやわらかい
   */
  skyWash: SUNNY ? 0.3 : 0.4,
  /** かすみの色（空の地の明るさに掛ける。階調を通すと青は紫へ寄るので、赤を抑えた水色にしておく） */
  skyWashTint: [0.5, 1.02, 1.4] as [number, number, number],
  /**
   * 昼に外から見る窓ガラスの濃さ（不透明度）。昼の室内は外よりずっと暗く、ガラスは空を映す暗い面に見える。
   * 透明のままだと、室内が外と同じ明るさで丸見えになり、窓が「穴」に見えていた（御社スタッフの外観パース: 窓は暗く、室内がうっすら見える）
   */
  glassOutside: 0.5,
  /**
   * 陰影のテイスト（InteriorStyle.lowKey）の昼の室内: 露出・窓からの面の光の倍率・室内の素材が受ける拡散光の倍率。
   * 光そのものは屋外と同じ配分にしておく（窓の外は外観と同じ明るさで見える）。室内は、拡散光を素材の側で絞り、
   * 窓からの面の光と日差しだけで明暗を作る。閲覧表示（面の光なし）は、拡散光を少し多めに残す
   */
  lowKeyExposure: 1.0,
  lowKeyPortal: 0.25,
  lowKeyIndirect: 0.18,
  lowKeyIndirectBrowse: 0.3,
};

/** 仕上げの階調（画面に出す直前の色に掛ける）: 周辺減光・中間の明暗・彩度 */
const GRADE_SHADER = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    vignette: { value: DEFAULT_LOOK.vignette },
    contrast: { value: DEFAULT_LOOK.contrast },
    saturation: { value: DEFAULT_LOOK.saturation },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float vignette;
    uniform float contrast;
    uniform float saturation;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D( tDiffuse, vUv );
      vec2 q = ( vUv - 0.5 ) * vec2( 1.0, 0.82 );
      float edge = smoothstep( 0.32, 0.78, length( q ) );
      c.rgb *= 1.0 - vignette * edge;
      vec3 s = c.rgb * c.rgb * ( 3.0 - 2.0 * c.rgb );
      c.rgb = mix( c.rgb, s, contrast );
      float l = dot( c.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
      c.rgb = mix( vec3( l ), c.rgb, saturation );
      gl_FragColor = c;
    }`,
};

/**
 * 影のずらし量（影の奥行き 200m に対する割合。−0.0002 = 4cm）。室内では 5mm にする: 影は壁の裏側（室内の面）で描いているので、
 * 4cm のずらしでは、日の当たる壁の入隅・窓の脇に、4cm 幅の白い光の筋（ぎざぎざの線）が漏れていた。
 * 描く手間は変わらない（影の絵は同じで、読むときのずらしだけ）。屋外は、葉の影のちらつきを抑えるため今までどおり
 */
const SHADOW_BIAS = -0.0002;
const SHADOW_BIAS_INDOOR = -0.000025;
/** カメラが室内か屋外かで決まる、影のずらし量。globalThis.__NO_INDOOR_SHADOW_BIAS = true で、室内も屋外と同じ（以前のまま） */
export const sunShadowBias = (outside: boolean): number => (outside || (globalThis as { __NO_INDOOR_SHADOW_BIAS?: boolean }).__NO_INDOOR_SHADOW_BIAS ? SHADOW_BIAS : SHADOW_BIAS_INDOOR);

/**
 * 外壁・屋根が影を落とす面。ふだん（null）は three.js の既定で、日の側から見て裏の面（= 室内の側の壁の面）だけが影を落とす。
 * それだと、日の当たる壁との入隅で、影のぼかしの幅だけ室内の面の先へはみ出して読み、2cm ほどの白い筋が縦に残っていた。
 * 室内から見るときは外側の面（壁の厚みの分だけ手前）も影を落として、すき間を無くす。描く三角形と回数は変わらない。
 * 屋外は今までどおり（外壁の面に自分の影のしみを出さない）。globalThis.__NO_SKIN_CAST = true で切る
 */
export const skinShadowSide = (outside: boolean): THREE.Side | null => (outside || (globalThis as { __NO_SKIN_CAST?: boolean }).__NO_SKIN_CAST ? null : THREE.DoubleSide);
const SKIN_KEYS = ['ext.wall', 'ext.accent', 'ext.wallTop', 'ext.roof'];

export class ArchCamera extends THREE.PerspectiveCamera {
  shiftY = 0;
  updateProjectionMatrix() {
    super.updateProjectionMatrix();
    if (this.shiftY) {
      this.projectionMatrix.elements[9] += this.shiftY;
      this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
    }
  }
}

export interface CameraView {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  /** 縦線補正（true ならカメラを水平にしてレンズシフトで構図を合わせる） */
  architectural?: boolean;
}

/** クリックした点の下にある物（どのグループの、どの素材の面か） */
export interface PickHit {
  group: 'building' | 'furniture' | 'landscape' | 'roof' | 'cut' | 'ground';
  matKey: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

export interface SceneState {
  model: BuildingModel;
  meta: BuildingMeta;
  roof: RoofInfo;
  site: SiteInfo;
  /** 外構の配置（植栽・舗装・車。夜景の照明や平面図に使う） */
  plan: LandscapePlan;
  lights: LightPoint[];
  occupancy: Map<string, Footprint[]>;
}

/**
 * 葉（観葉植物・室内の木）の茂る範囲を、0.3m の升目ごとの箱にする（内観のカット選びで、葉の中・葉のすぐ後ろにカメラを置かないため）。
 * 葉は 1 つのメッシュにまとめてあるので、頂点を升目に振り分けて、升目ごとの高さの範囲を取る
 */
function leafBoxes(root: THREE.Object3D, keep?: (x: number, z: number) => boolean): FrameBox[] {
  const CELL = 0.3;
  const cells = new Map<string, FrameBox>();
  const v = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !/leaf/i.test((m.userData.matKey as string | undefined) ?? '')) return;
    const pos = m.geometry.getAttribute('position');
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos as THREE.BufferAttribute, i).applyMatrix4(m.matrixWorld);
      if (keep && !keep(v.x, v.z)) continue;
      const ix = Math.floor(v.x / CELL);
      const iz = Math.floor(v.z / CELL);
      const k = `${ix},${iz}`;
      const c = cells.get(k);
      if (c) {
        c.y0 = Math.min(c.y0, v.y);
        c.y1 = Math.max(c.y1, v.y);
      } else cells.set(k, { minX: ix * CELL, maxX: (ix + 1) * CELL, minZ: iz * CELL, maxZ: (iz + 1) * CELL, y0: v.y, y1: v.y, cls: 'green' });
    }
  });
  return [...cells.values()].filter((c) => c.y1 - c.y0 > 0.05);
}

/**
 * 太陽を場面に置くか。夜は強さ 0 のまま置いておく。外すと灯りの数が夕景と変わり、20 本あまりの描画プログラムを組み立て直す
 * （夜景を押してから絵が出るまで、それだけで 10 秒以上。チケット 53）。強さ 0 なので絵は変わらない。
 * globalThis.__NO_NIGHT_SUN = true で外す（元の動き）
 */
export const sunInScene = (tod: DesignOptions['timeOfDay'], share: number) => share > 0.001 || (tod === 'night' && !(globalThis as { __NO_NIGHT_SUN?: boolean }).__NO_NIGHT_SUN);

/** 部屋 id → 床の高さ（ワールド座標 m） */
function floorHeights(model: BuildingModel): Map<string, number> {
  return new Map(model.floors.flatMap((f) => f.rooms.map((r): [string, number] => [r.id, (f.elevation + roomFloorOffsetMm(r)) / 1000])));
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new ArchCamera(50, 1, 0.05, 2000);
  readonly controls: OrbitControls;
  readonly composer: EffectComposer;
  readonly sun = new THREE.DirectionalLight('#fff3e0', 3);
  readonly hemi = new THREE.HemisphereLight('#dbe8ff', '#6b6a5e', 0.35);
  /** 床・壁からの照り返し（下向きの面＝天井・軒裏に当たる光）。空の環境光は下半分が地面の色で暗く、天井が濁って見えるので補う */
  readonly bounce = new THREE.HemisphereLight('#f6eee2', '#000000', 0.2);
  readonly root = new THREE.Group();
  readonly groups = {
    building: new THREE.Group(),
    roof: new THREE.Group(),
    furniture: new THREE.Group(),
    /** 輪切り（模型）表示用に作り直した建物・家具 */
    cut: new THREE.Group(),
    landscape: new THREE.Group(),
    context: new THREE.Group(),
    /** 日照の地形（国土地理院の標高。src/sun/context.ts が置く。解析の遮蔽物の種別 'terrain'） */
    terrain: new THREE.Group(),
    overlay: new THREE.Group(),
    lights: new THREE.Group(),
    /** 設計の 3D データ（3DS など）で置き換えた正確な建物。setModel では消さない（src/app/externalBuilding.ts が管理） */
    external: new THREE.Group(),
  };
  registry: MaterialRegistry;
  state: SceneState | null = null;
  design: DesignOptions;
  /** 開閉できる扉（部品ごとの Group） */
  /** at: 閉じた状態の板の中心（y は板の下端 = その階の床） */
  private doors: { info: DoorInfo; group: THREE.Group; at: THREE.Vector3 }[] = [];
  sunDir = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
  /** 実物モデルの非同期配置の世代（図面を読み直したら古い配置を捨てる） */
  private modelGen = 0;
  /** 後から届く部品の待ち合わせ。書き出しは、部品がそろってから撮る（assetsReady） */
  private loads = new LoadGate();
  /** 椅子・照明・実写の素材の読み込みが終わるまで待つ（終わらないときは上限の時間で戻る）。書き出しの入口はこれを待ってから撮る */
  assetsReady(): Promise<boolean> {
    return this.loads.settle();
  }
  private gtao: GTAOPass;
  private smaa: SMAAPass;
  private _dirty = true;
  /** 場面（形・光・材料）が変わった: 影も描き直す。カメラだけの移動では影は描き直さない（重い） */
  private get dirty() {
    return this._dirty;
  }
  private set dirty(v: boolean) {
    this._dirty = v;
    if (v) {
      this.shadowDirty = true;
      this.gateStale.add('screen').add('composer');
    }
  }
  /**
   * 描く準備（プログラムの組み立て・素材の転送）を、画面を止めずに待つ（shaderGate.ts）。
   * 操作中の軽い描き方（画面へ直接）と、止まった絵（後処理の下描き）では別のプログラムになるので、それぞれに確かめる
   */
  private gate!: ShaderGate;
  private gateInside: boolean | null = null;
  private gateStale = new Set<'screen' | 'composer'>(['screen', 'composer']);
  private canDraw(kind: 'screen' | 'composer'): boolean {
    if (shaderGateOff() || this.contextLost) return true;
    if (this.gateStale.delete(kind)) {
      // 照明・窓からの光の出し入れを、描くときと同じにしてから数える
      this.gate.prepare(this.scene, this.camera, kind === 'screen' ? null : this.composer.readBuffer);
    }
    return this.gate.ready();
  }
  /**
   * まだ見ていない時間帯の描く準備を、手が止まっている間に済ませておく（warmTimes）。
   * 夕景・夜景は灯りの数が違うので、最初に押したときにプログラムを 20 本あまり組み立て直していた
   */
  private warmGate!: ShaderGate;
  private warmed = new Set<string>();
  /** どの家・どのテイストで済ませたか（時間帯は除く）。変わったら取り直す */
  private warmedFor: { state: SceneState | null; look: string } = { state: null, look: '' };
  private warming: { key: string } | null = null;
  private warmRT: THREE.WebGLRenderTarget | null = null;
  /** 止まった絵を段に分けて描く（GPU の無い機械だけ。stillFrame.ts） */
  private still!: StillFrame;
  /** 最後に 3D の画面をドラッグ・ホイールで触った時刻 */
  private lastInput = -Infinity;
  /** 途中でやめてやり直した回数。続けてやり直すときは、いちどに描いて必ず絵を出す */
  private stillRetry = 0;
  /** 最後に止まった絵を描いた時刻（手が空いたかの判断に使う） */
  private stillAt = 0;
  /**
   * 影の描き直しが要る。three.js の needsUpdate は「次の render() で 1 回」なので、ここで直接立てると
   * 環境マップ（PMREM）やサムネイルなど別の描画に食われて、画面の影が古いまま（全部影の中）になる。
   * 自分の描画の直前（flushShadow）で立てる
   */
  private shadowDirty = true;
  private flushShadow() {
    if (!this.shadowDirty) return;
    this.shadowDirty = false;
    this.renderer.shadowMap.needsUpdate = true;
  }
  /** 最後にカメラが動いた時刻（操作中は軽い描画にする） */
  private lastMove = 0;
  private hqPending = false;
  private keys = new Set<string>();
  private walkOcc: { state: SceneState; cut: string; occ: ReturnType<typeof buildOccluder> } | null = null;
  /** 切断表示（輪切り／断面）の状態（null = 通常表示） */
  private cut: CutSpec | null = null;
  private cutBuilt: { key: string } | null = null;
  /** 家全体の家具から決めたこと（輪切り・断面でも同じにする）: 大きい鉢を置く部屋と、アクセントの壁の手掛かり（テレビの位置） */
  private furPlan: { potRoom: string | null; accentHints: { level: number; x: number; y: number }[] } | null = null;
  /** 輪切り模型の部屋名タグ */
  private roomLabels = true;
  private staffNotes = true;
  /** 歩行の速度（慣性付き）と、ホイール操作で残っている前進量 */
  private walkVel = new THREE.Vector3();
  private walkImpulse = new THREE.Vector3();
  /** 目線モードの見回し: 指の位置（2 本指のつまみで前後） */
  private walkPtrs = new Map<number, { x: number; y: number }>();
  /** 回転表示のまま、室内でその場の見回しをしている間（ドラッグ中だけ true） */
  private lookHere = false;
  /** 動かし方の決まり（軸・上下の限界・家を画面に残す）。orbitRules.ts */
  readonly guide: OrbitGuide;
  /** 回している間、軸の位置に出す印（保存する画像・動画には写らない） */
  private pivotMark: PivotMark;
  private walkPinch: number | null = null;
  /** 目線モードの目の高さ（床から）。身長 170cm の人の目の高さ ≒ 1.6m */
  eyeHeight = 1.6;
  /** 歩くときの揺れ（歩幅に合わせた小さな上下・左右）。酔う人のために切れる */
  walkBob = true;
  /** いまカメラに足している揺れのずれ（歩行の計算の前に引き、後で足し直す） */
  private bob = new THREE.Vector3();
  private bobAmp = 0;
  /** 歩いた距離（歩幅の位相） */
  private stride = 0;
  /** 体の向き（視線より少し遅れて付いてくる。null = 視線と同じ） */
  private bodyYaw: number | null = null;
  /** ←/→ キーで向きを変える速さ（ラジアン/秒。慣性付き） */
  private turnVel = 0;
  /** 目線モードの画角: 通常（人が注視して見ている範囲）と広角（視野の端まで入る引きの目線） */
  static readonly WALK_FOV = 62;
  static readonly WALK_FOV_WIDE = 84;
  walkWide = false;
  private fovTo: number | null = null;
  private fovBeforeWalk: number | null = null;
  /** 目線モードの状態が変わった（現在地・向き・階・広角）ときに呼ばれる（現在地の地図が使う） */
  onWalkChange: (() => void) | null = null;
  /** ホイールのズームで残っている移動量（数フレームかけてなめらかに消化する） */
  private zoomRemain = new THREE.Vector3();
  /** 操作中の 1 コマにかかった時間の平均（重い環境では操作中だけ解像度を下げる） */
  private motionFrameMs = 16;
  private lastTick = performance.now();
  private camMoved() {
    this.cullTown();
    this.syncDayLights();
    this.placeNorthMarker();
    this.declutterLabels();
    this._dirty = true;
    this.lastMove = performance.now();
  }
  /**
   * 昼の室内の補助光（点光源）は壁・屋根で遮られないので、外から見ると 2 階の部屋の光が外壁を抜けて
   * 下の屋根や外壁に光の丸を落とす。カメラが建物の外にいる昼は消す（夕景・夜景は窓の灯りとして点けたまま）
   */
  private syncDayLights() {
    this.applyLightsVisibility();
    this.applyLightBalance();
  }
  /**
   * 光の配分（外観／内観）。室内は床の照り返し・空の拡散光を強めにして天井まで明るく（これまでの値）。
   * 外から見るときは、その拡散光が外壁を一様に照らして「日なたも日陰も同じ灰色」の平板な絵になっていたので、
   * 拡散光を抑えて太陽の明暗（日なた・日陰・影）を立てる。写真の外観はこの明暗差で立体に見える
   */
  private lightBase = { sun: 0, hemi: 0, bounce: 0, env: 0.66 };
  /**
   * 室内から外を見るとき、ガラスに室内の明るい環境が映り込んで、窓の外の木や中庭が白くかすんで見えていた。
   * 室内の視点では映り込みとガラスの色の濃さを抑える（御社の提案パースは、ガラス越しの中庭の緑がはっきり見える）
   */
  private tuneGlass(outside: boolean) {
    const g = this.registry.get('ext.glass') as THREE.MeshPhysicalMaterial;
    if (!g?.userData?.isGlass) return;
    const tod = this.design.timeOfDay;
    const night = tod === 'night';
    // 昼・朝に外から見る窓: 空を映す暗いガラス（夕景・夜は、室内の明かりを見せるので透明のまま）
    const dark = outside && (tod === 'day' || tod === 'morning') && !this.design.clay;
    const env = outside ? (dark ? 1.5 : 1.1) : 0.15;
    const op = night ? 0.08 : outside ? (dark ? this.look.glassOutside : 0.13) : 0.05;
    const col = dark ? 0x46535b : 0xf2f6f7;
    if (g.envMapIntensity !== env || g.opacity !== op || g.color.getHex() !== col) {
      g.envMapIntensity = env;
      g.opacity = op;
      g.color.setHex(col);
      this._dirty = true;
    }
    // 型板ガラス（浴室・トイレの窓）: 昼に外から見ると、白く光る札ではなく、透明ガラスより少し明るいグレーの面
    const fr = this.registry.get('ext.glassFrosted') as THREE.MeshPhysicalMaterial | undefined;
    if (fr?.userData?.isGlass) {
      const fc = dark ? 0x8f999f : night ? 0xfff1d6 : 0xeef2f4;
      if (fr.color.getHex() !== fc) {
        fr.color.setHex(fc);
        this._dirty = true;
      }
    }
  }
  private balanceOutside: string | null = null;
  /** 焼いた光（スイッチ bakedLight。無ければ何もしない） */
  readonly light = new SceneLight(this);
  /** いまいる部屋（焼いた光の露出を部屋ごとに固定する） */
  private litRoom: string | null = null;
  /** 時間帯ごとの露出（室内では壁の明るさで補正する前の値） */
  private exposureBase = 1;
  private applyLightBalance(force = false) {
    const outside = !this.cameraInside();
    // 焼いた光の室内: 外の光は外観と同じ配分（窓の外が外観と同じ光で見える）。室内は焼いた光に置き換わる（roomProbe.ts）
    const baked = this.light.on && !outside && !this.cut;
    this.tuneGlass(outside);
    const cast = skinShadowSide(outside);
    for (const k of [...SKIN_KEYS, ...this.registry.zoneKeys()]) {
      const m = this.registry.get(k);
      if (m.shadowSide === cast) continue;
      m.shadowSide = cast;
      this.shadowDirty = true;
    }
    // 窓からの面の光が点いているか（仕上げ表示の室内）。閲覧表示では点けないので、均一な光を今までどおりにする
    const portalsOn = !outside && this.portalGroup.visible;
    // 陰影のテイストの昼の室内か（夕景・夜は照明の絵なので、ほかのテイストと同じ）
    const tod0 = this.design.timeOfDay;
    const lowKey = !outside && this.lowKey() && (tod0 === 'day' || tod0 === 'morning');
    if (baked) this.light.room = this.litRoom = this.roomAtCamera()?.ri.room.id ?? this.litRoom;
    const balanceKey = `${outside}|${portalsOn}|${lowKey}${baked ? `|${this.litRoom}` : ''}`;
    if (!force && balanceKey === this.balanceOutside) return;
    this.balanceOutside = balanceKey;
    if (!this.sunCoverage) this.sun.shadow.bias = sunShadowBias(outside);
    if (this.hazeInside === outside) {
      this.hazeInside = !outside;
      this.applyHaze();
    }
    const night = this.design.timeOfDay === 'night';
    const b = this.lightBase;
    roomProbeUniforms.roomIndirect.value = lowKey ? (portalsOn ? this.look.lowKeyIndirect : this.look.lowKeyIndirectBrowse) : 1;
    if (((outside || baked) && !night) || lowKey) {
      // 屋外の昼。陰影のテイストの室内も、光は屋外と同じ配分（窓の外が外観と同じ明るさで見える。室内は素材の側で拡散光を絞る）
      this.sun.intensity = b.sun * this.look.extSun;
      this.hemi.intensity = b.hemi * this.look.extHemi;
      this.bounce.intensity = b.bounce * this.look.extBounce;
      this.scene.environmentIntensity = b.env * this.look.extEnv;
    } else if (!outside && !night) {
      // 室内（昼）: 全体を均一に照らす光（空の拡散光・床の照り返し・環境光）を少し抑えて、窓から入る日差しとの明暗を残す。
      // 御社の提案パースは、白い壁でも面ごとに明るさが違い、奥は暗く沈む。以前の値では白い壁が白飛びして平板だった
      // 2026-11-13: 窓からの光を面の光（assignPortals）で入れたので、均一な光はさらに抑える。窓の近くから奥へ、明るさの勾配ができる
      this.sun.intensity = b.sun;
      // 夕景は今までどおり: 均一な光を抑えると、照明の暖色だけが勝って橙色に寄りすぎる
      const cut = portalsOn && this.design.timeOfDay !== 'evening';
      // 上からの拡散光（床を照らす）: 空の明るさ（b.hemi は夜明け 0.08 〜 昼 0.2）に合わせて足す。夕景は弱く、照明の雰囲気を残す
      const dayK = Math.min(1, Math.max(0, (b.hemi - 0.08) / 0.12));
      this.hemi.intensity = b.hemi * (cut ? this.look.hemi : 0.8) + this.look.floorFill * dayK * (this.design.timeOfDay === 'evening' ? 0.35 : 1);
      this.bounce.intensity = b.bounce * (cut ? this.ceilingBounce() : 0.72);
      this.scene.environmentIntensity = b.env * (cut ? this.look.env : 0.9);
    } else if (outside) {
      // 夜の外観: 空の残光と街の明かりの分だけ周囲光を足す（建物が真っ黒な影にならず、外壁の形が読める）
      this.sun.intensity = b.sun;
      this.hemi.intensity = 0.3;
      this.bounce.intensity = b.bounce;
      this.scene.environmentIntensity = 0.55;
    } else {
      // 夜の室内: 照明は下向き（updateInteriorLights）。天井と壁の上の方は、床・家具からの照り返しで明るくなる
      this.sun.intensity = b.sun;
      this.hemi.intensity = b.hemi;
      this.bounce.intensity = Math.max(b.bounce, this.look.nightBounce);
      this.scene.environmentIntensity = b.env;
    }
    // 露出: 室内（面の光あり）は壁の明るさに合わせる
    this.renderer.toneMappingExposure = this.exposureBase * (portalsOn && this.design.timeOfDay !== 'evening' ? this.wallExposureGain() : this.exteriorExposureGain(outside));
    // 焼いた光の室内: 露出は部屋ごとに固定。室内は屋外の数十分の 1 の明るさなので、そのまま露出を上げると窓の外・空・かすみ・照明の面まで
    // 一緒に白く飛ぶ。建築写真の重ね撮り（室内用と窓用の 2 枚を合わせる）と同じに、窓の外は今までの露出で写し、室内の光だけを部屋の倍率で上げる
    if (this.light.on && !baked) this.renderer.toneMappingExposure *= this.look.agxExterior;
    if (baked) {
      this.renderer.toneMappingExposure = this.exposureBase * this.look.bakedExposure;
      this.setRoomGain(this.light.gain(this.litRoom), force);
    } else {
      this.gainTo = null;
      // 外から見るとき: 室内は部屋ごとに持ち上げない（暗い玄関の倍率のまま外へ出ると、窓がどれも真っ白に光る）。
      // 焼いた光は外の光と同じ物差しなので、そのまま少しだけ足す = 昼は暗い窓、夜は灯りのともる窓
      if (this.light.on) this.applyRoomGain(this.light.gain('outside'));
    }
    // 焼いた光には、隅の陰りがもう入っている。画面の陰影の計算を重ねると、隅が二重に暗くなる
    this.gtao.enabled = !baked;
    // 光のにじみ: 屋外の昼は弱く（日なたの白い壁や隣家の箱まで光って見える）。室内と夕景・夜景は、窓・照明がにじむ
    const dusk = this.design.timeOfDay === 'evening' || night;
    this.bloom.strength = this.lowPower ? 0 : this.look.bloom * (outside && !dusk ? 0.35 : baked ? this.look.bakedBloom : 1);
    this.bloom.enabled = !this.lowPower && this.screenFinish && !this.planFlat();
    // 室内の視点では空（青）の環境光をやめ、暖かい無彩色の環境光にする（グレーの壁・白い布が青くかぶらない）
    const indoorEnv = !outside && !baked && this.envIndoorRT ? this.envIndoorRT.texture : this.envRT?.texture ?? null;
    if (this.scene.environment !== indoorEnv) this.scene.environment = indoorEnv;
    this.hemi.color.set(outside || lowKey ? '#dbe8ff' : '#efeae2');
    this._dirty = true;
  }
  /**
   * 床 → 天井への照り返しの倍率（昼の室内）。白い壁の内装は look.bounce、グレー〜濃い壁の内装は look.bounceGrey
   * （天井を壁と同じ調子に見せる。白模型は白い壁の扱い）
   */
  private ceilingBounce(): number {
    if (this.design.clay || (globalThis as { __NO_CEILING_TONE?: boolean }).__NO_CEILING_TONE) return this.look.bounce;
    return wallToneBounce(interiorFor(this.design).wall.color, this.look.bounce, this.look.bounceGrey);
  }
  /** 陰影のテイストか（白模型では使わない） */
  private lowKey(): boolean {
    return !!interiorFor(this.design).lowKey && !this.design.clay;
  }
  /**
   * 床 → 天井への照り返しの色。昼は、床の色に少し染める（オークの床の家は、天井がわずかに暖かい白になる。明るさは変えない）
   */
  private tintBounce() {
    const tod = this.design.timeOfDay;
    this.bounce.color.set(tod === 'evening' ? '#f3d9bd' : tod === 'night' ? '#f1e2cf' : '#f4efe8');
    if (tod === 'evening' || tod === 'night' || this.look.bounceTint <= 0) return;
    const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const l0 = lum(this.bounce.color);
    this.bounce.color.lerp(new THREE.Color(interiorFor(this.design).floor.color), this.look.bounceTint);
    this.bounce.color.multiplyScalar(l0 / Math.max(1e-4, lum(this.bounce.color)));
  }
  /**
   * 壁の明るさに合わせた露出の倍率。白い壁（明るさ 0.76）を 1 として、濃い壁ほど上げる（カメラが暗い部屋で露出を上げるのと同じ）
   */
  wallExposureGain(): number {
    // 陰影のテイスト: 壁の暗さに合わせて露出を上げない（暗い壁は暗いまま。窓の外が白く飛ばない）
    if (this.lowKey()) return this.look.lowKeyExposure;
    if (this.look.autoExposure <= 0) return this.look.interiorBoost;
    const wc = new THREE.Color(interiorFor(this.design).wall.color);
    const lum = 0.2126 * wc.r + 0.7152 * wc.g + 0.0722 * wc.b;
    return Math.min(2.6, this.look.interiorBoost * Math.max(1, Math.pow(0.76 / Math.max(0.06, lum), this.look.autoExposure)));
  }
  /** 屋外（昼・朝）の露出の倍率（書き出しでも同じ値を掛ける）。室内・夕景・夜景は 1 */
  exteriorExposureGain(outside = !this.cameraInside()): number {
    const tod = this.design.timeOfDay;
    return outside && (tod === 'day' || tod === 'morning') ? this.look.extExposure : 1;
  }
  /** 内観の露出の倍率（昼・朝で、窓からの面の光が使えるときだけ壁の明るさに合わせる。夕景・夜景・スマホは 0 = 今までどおり） */
  interiorExposureGain(): number {
    const tod = this.design.timeOfDay;
    return this.portalLights.length > 0 && (tod === 'day' || tod === 'morning') ? this.wallExposureGain() : 0;
  }
  /** 部屋の倍率の行き先（null = 焼いた光の室内ではない） */
  private gainTo: THREE.Vector3 | null = null;
  /** 部屋を移ったときは、目が慣れるのと同じに 0.5 秒ほどかけて明るさを合わせる（急に明るさが跳ばない）。初めて入ったとき・数字を直したときはすぐ */
  private setRoomGain(to: THREE.Vector3, now: boolean) {
    const jump = now || !this.gainTo;
    this.gainTo = to;
    if (jump) this.applyRoomGain(to);
  }
  private applyRoomGain(gain: THREE.Vector3) {
    const u = this.light.uniforms;
    const glass = this.light.pack!.conditions.glass;
    u.bakeGain.value.copy(gain);
    // 日だまりは、実際の比（部屋の光の数十倍）のままだと床の木目まで真っ白に飛ぶ。写真の白飛びを抑える現像と同じに、上限を付ける。
    // 壁や天井へはね返る光は、実際の比のまま（焼いた光に入っている）
    u.bakeGlass.value.copy(gain).multiplyScalar(glass * Math.min(1, this.look.bakedSun / (glass * Math.max(gain.x, gain.y, gain.z))));
  }
  /** 毎フレーム: 部屋の倍率を行き先へ近づける。近づけたら true（もう 1 枚描く） */
  private easeRoomGain(dt: number): boolean {
    if (!this.gainTo || !this.light.on) return false;
    const now = this.light.uniforms.bakeGain.value as THREE.Vector3;
    const off = Math.abs(Math.log(now.y / this.gainTo.y));
    if (off < 0.002) return false;
    const k = off < 0.02 ? 1 : 1 - Math.exp(-dt * 6);
    this.applyRoomGain(new THREE.Vector3(now.x * (this.gainTo.x / now.x) ** k, now.y * (this.gainTo.y / now.y) ** k, now.z * (this.gainTo.z / now.z) ** k));
    return true;
  }
  /** 焼いた光を貼った・外したあと */
  relight() {
    this.probeDirty = true;
    // 階調は AgX: 焼いた光は明暗の幅が広く、ACES では木の色が橙に転び、白い壁の日なたが黄色くなる（docs/specs/focus-3d/phase4.md の比較）。
    // 室内と外を行き来するたびに描くプログラムを作り直さないよう、焼いた光がある間は外観も同じ階調にする
    this.renderer.toneMapping = this.light.on ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping;
    this.applyLightsVisibility();
    this.applyLightBalance(true);
    this._dirty = true;
  }
  /** 光の配分と露出を、いまの状態（室内／屋外・照明の表示）で計算し直す（書き出しの前後で呼ぶ） */
  refreshLightBalance() {
    this.applyLightBalance(true);
  }
  /**
   * 画面用の後処理（光のにじみ・階調）を切る／戻す。
   * 書き出し（カット集・資料の下絵）は、2D の写真仕上げ（finishPhoto）が同じ処理をするので、二重に掛けない
   */
  setScreenFinish(on: boolean) {
    this.screenFinish = on;
    this.bloom.enabled = on && !this.lowPower && !this.planFlat();
    this.grade.enabled = on;
  }
  private screenFinish = true;
  /**
   * スマホ・タブレット（指で操作する端末）: 面の光（窓からの光）と光のにじみは使わない。
   * どちらも画面の全部の点で計算が増えるので、歩いている間のコマ数が落ちる。光の配分は今までどおり
   */
  readonly lowPower = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  /** カメラが建物の箱の中（室内の視点）か */
  /** カメラが建物の中にあるか（決めの 1 枚の、露出の決め方を分ける） */
  cameraIndoors(): boolean {
    return this.cameraInside();
  }
  private cameraInside(): boolean {
    const b = this.state?.meta.bbox;
    const p = this.camera.position;
    return !!b && p.x > b.min.x + 0.2 && p.x < b.max.x - 0.2 && p.z > b.min.z + 0.2 && p.z < b.max.z - 0.2 && p.y < b.max.y;
  }
  private raf = 0;
  private skyTex: THREE.DataTexture | null = null;
  /** 空を背景（scene.background）ではなく大きな球で描く（縦画面・広い画角で背景の立方体が崩れる環境向け。体験リンクで使う） */
  private skyDome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  /**
   * 実写の空（雲のある空の写真）の球と、地平線のかすみの帯。
   * 画面の空が平らなグラデーションだと絵が冷たく見えるので、外観を立ち上げた最初から写真の空にする。
   * 球・帯はレイヤー 1 に置き、画面のカメラだけが写す（立面図の作図・部屋の映り込みの撮影には写らない）
   */
  private photoSky: { dome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>; haze: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>; mode: string; hdri: Hdri } | null = null;
  /** 画面に実写の空を使うか。日照の検討（時刻で空の色が変わる）では手続きの空に戻す */
  private photoSkyOn = true;
  private photoSkyToken = 0;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  /** 室内の視点用の環境光（空の青を持ち込まない暖かい無彩色）。施工写真の室内は白が白く、グレーがグレーに見える */
  private envIndoorRT: THREE.WebGLRenderTarget | null = null;
  /** 部屋の映り込み（roomProbe.ts）: いまいる部屋の中心から撮った 6 面の絵 */
  private probeRT: THREE.WebGLCubeRenderTarget | null = null;
  private probeCam: THREE.CubeCamera | null = null;
  private probeEnv: THREE.WebGLRenderTarget | null = null;
  private probeRoom = '';
  private probeDirty = true;
  /** 窓からの空の光（面の光）: 外壁の窓の一覧と、いまいる部屋の窓に割り当てる光の持ち駒 */
  /** 絵づくりの値（DEFAULT_LOOK）。書き換えたら applyLook() */
  look = { ...DEFAULT_LOOK };
  applyLook() {
    this.bloom.radius = this.look.bloomRadius;
    this.bloom.threshold = this.look.bloomThreshold;
    const gu = this.grade.uniforms as Record<string, { value: number }>;
    gu.vignette.value = this.planFlat() ? 0 : this.look.vignette;
    gu.contrast.value = this.look.contrast;
    gu.saturation.value = this.look.saturation;
    roomProbeUniforms.roomProbeGain.value = this.look.probeGain;
    this.tintBounce();
    this.portalKey = '';
    this.updateInteriorLights();
    this.applyLightBalance(true);
    this.placePhotoSky();
    this.applyHaze();
    this.dirty = true;
  }
  /** 室内の灯りの 2 組（室内から見るとき／外から見るとき）。updateInteriorLights が作る */
  private lampSets: { inner: THREE.Group; outer: THREE.Group } | null = null;
  private portals: WindowPortal[] = [];
  private portalLights: THREE.RectAreaLight[] = [];
  private portalGroup = new THREE.Group();
  private portalKey = '';
  private bloom!: UnrealBloomPass;
  private grade!: ShaderPass;
  quality: 'fast' | 'high' = 'high';
  /**
   * 表示の重さ: 'browse'（閲覧。見て回る間は後処理なし・操作中は解像度を落として軽く）／'finish'（仕上げ。止まると GTAO・SMAA 込みで描く）。
   * 保存・書き出し（capture / renderStudio / renderPhotoreal）は表示モードに関係なく常に高品質
   */
  viewMode: 'browse' | 'finish' = 'browse';
  /** 操作中に解像度を落としている（復帰時に元の解像度へ戻す） */
  private motionPR = false;
  /** GPU を使わないソフトウェア描画か（描画がとても遅いので、仕上げ表示・細かく描いて縮める処理を既定にしない） */
  softwareGL = false;
  /** 仕上げ表示を既定にしてよい環境か（マウスで操作するパソコンで、GPU で描けるとき） */
  get finishByDefault(): boolean {
    return !this.lowPower && !this.softwareGL;
  }
  contextLost = false;
  userData: Record<string, unknown> = {};
  /**
   * 外部の建物（groups.external）のワールド bbox を速く返す関数（src/app/externalBuilding.ts が置く: 配置の箱の 8 隅から計算）。
   * 無ければ externalBox() は全頂点を歩く
   */
  externalBounds: (() => THREE.Box3 | null) | null = null;
  private shotCache: { state: SceneState; interiors: Map<string, Shot[]>; ext: { pick?: ExteriorPick }; facts?: ExteriorFacts } | null = null;
  /**
   * 直近にカットの一覧を作り直したときの手間（光線の本数・数えた構図の数・掛かった時間 ms・これまでに作り直した回数 rebuilds）。作り直していなければ前回のまま。
   * 一覧づくりは画面を止めたまま走るので、遅くなっていないかを点検で見張る（時間は機械でぶれるので、本数で見る）
   */
  shotCost: (typeof shotCost & { ms: number; rebuilds: number }) | null = null;
  /** 点検用: 内観のカット選びの途中経過を受け取る入れ物（点検用の撮影ページだけが入れる。ふだんは null = 何も記録しない） */
  shotPickProbe: ShotPickProbe | null = null;
  /** 影の範囲の中心（PDF の建物と外部の建物の和）。fitShadow が決める */
  private shadowCenter: THREE.Vector3 | null = null;
  /** 外部の建物が PDF の建物に代わっている間、PDF 由来のグループを隠した */
  private pdfGroupsHidden = false;
  onAfterRender?: () => void;
  private anim: { from: CameraView; to: CameraView; t0: number; dur: number } | null = null;

  constructor(readonly container: HTMLElement, design: DesignOptions) {
    this.design = design;
    // 自動点検（スクリーンショット）用のフック
    (globalThis as any).__viewer = this;
    (globalThis as any).__THREE = THREE;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    // GPU を使わないソフトウェア描画（リモートデスクトップ・GPU の無いサーバーなど）では、重い仕上げ表示を既定にしない
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const name = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
      this.softwareGL = /swiftshader|llvmpipe|software|basic render/i.test(name);
    } catch {
      this.softwareGL = false;
    }
    this.renderer.shadowMap.enabled = true;
    // 影の縁をやわらかく。写真仕上げ（studio）と同じ
    // PCFSoft は無くなり、three.js が最初の影を描くときに PCF へ読み替える。はじめから PCF にする（後から変わると、先に組み立てたプログラムが全部やり直しになる）
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // 影はカメラを動かしただけでは変わらないので、場面が変わったときだけ描き直す
    this.renderer.shadowMap.autoUpdate = false;
    // 写真的なトーン（ハイライトの転び方が自然で、白い壁が飛ばない）
    // レイヤー 1 = 実写の空の球とかすみの帯（画面のカメラだけが写す）
    this.camera.layers.enable(1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    // GPU がリセットされた後は、GPU 上にしか無い空の環境マップを作り直す
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.updateEnvironment();
      this.dirty = true;
    });
    this.renderer.domElement.addEventListener('webglcontextlost', () => {
      this.contextLost = true;
    });
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    // 面の光（窓からの空の光）の計算に使う表を用意し、持ち駒を置く。数を変えるとシェーダーを作り直すので、
    // いつも同じ数だけ置き、使わない分は明るさ 0 にする。室内の昼の点の光（groups.lights）と違い、閲覧表示でも使う
    RectAreaLightUniformsLib.init();
    this.portalGroup.name = 'window-portals';
    this.portalGroup.visible = false;
    for (let i = 0; i < (this.lowPower ? 0 : PORTAL_MAX); i++) {
      const pl = new THREE.RectAreaLight('#eef3ff', 0, 1, 1);
      this.portalLights.push(pl);
      this.portalGroup.add(pl);
    }
    this.scene.add(this.portalGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.rotateSpeed = 0.85;
    this.controls.panSpeed = 1.1;
    this.controls.zoomSpeed = 1.2;
    // どこを軸に回るか・どこまで回せるか・ずらす／寄る／引く範囲は orbitRules.ts の決まり（操作している間だけ効く）。
    // 上下の限界は毎コマ guide が決める: 見下ろしは真上の少し手前まで、見上げはカメラが地面に着くまで
    this.guide = new OrbitGuide(this.camera, this.controls, {
      scope: () => this.orbitScope(),
      groundY: (x, z) => this.groundYAt(x, z),
      blocked: (a, b) => this.moveBlocked(a, b),
      sees: (pos, quat, spread, houseOnly) => this.seesHouse(pos, quat, spread, houseOnly),
      maxPolar: () => (this.cut && 'level' in this.cut ? ORBIT_RULES.maxPolarModel : ORBIT_RULES.maxPolar),
      // 輪切り模型は、いつも模型のまん中を軸に回す
      pivotHome: () => !!this.cut && 'level' in this.cut,
      busy: () => !!this.anim,
      groundLook: () => !(this.cut && 'level' in this.cut),
      below: (pos) => this.surfaceBelow(pos),
      clear: () => zoomClear(!!this.cut || this.standingInside()),
      faceFill: (pos, quat) => (this.cut || this.standingInside() ? 0 : this.viewMix(pos, quat, THREE.FrontSide).face),
      hidden: (pos, quat, spread) => (this.standingInside() ? 0 : this.crownShare(pos, quat, spread)),
    }).install();
    this.pivotMark = new PivotMark(container);
    // ホイールは自前で処理する（OrbitControls のズームは中心に近づくほど一歩が小さくなり、途中で進まなくなる）。
    // 指 2 本のつまみは OrbitControls のまま（カーソル位置へ寄る）
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 0.05;
    this.controls.addEventListener('change', () => {
      this.camMoved();
    });
    this.controls.addEventListener('end', () => this.guide.gestureEnd());
    const el = this.renderer.domElement;
    // ダブルクリック: その点を画面のまん中（次に回すときの軸）にする
    el.addEventListener('dblclick', (e) => this.centerAt(e.clientX, e.clientY));
    // クリック（ほとんど動かさずに離した）で扉を開閉
    let downAt: { x: number; y: number; t: number } | null = null;
    const touched = (e: Event) => {
      if (e.type !== 'pointermove' || (e as PointerEvent).buttons) this.lastInput = performance.now();
    };
    for (const k of ['pointerdown', 'pointermove', 'wheel']) el.addEventListener(k, touched, { passive: true, capture: true });
    el.addEventListener('pointerdown', (e) => {
      if (e.button === 0) downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
    });
    el.addEventListener('pointerup', (e) => {
      const d0 = downAt;
      downAt = null;
      if (!d0 || e.button !== 0) return;
      if (Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 5 || performance.now() - d0.t > 400) return;
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      // 家具を置く・選ぶモードでは、扉の開閉より先にクリックを渡す（模型・断面の表示でも、上から見て家具を置ける）
      if (this.onPick) {
        const p = this.pickPoint(ndc);
        if (p) {
          this.onPick(p, ndc);
          return;
        }
      }
      // 扉の開閉は通常表示だけ（模型では扉を少し開けた形で作り直している）
      if (!this.cut && this.toggleDoorAt(ndc)) return;
      // 歩いているとき: 床をクリックすると、そこまで歩いていく（キーに慣れていない人も、行きたい所を押すだけで進める）
      if (this.navMode === 'walk' && !this.cut && this.walkToClick(ndc)) return;
      // 道具を開いていなければ、クリックした物を選んで直す（歩くモードでは扉の開閉だけ）
      if (this.onPickIdle && this.navMode !== 'walk') {
        const hit = this.pickHit(ndc);
        if (hit) this.onPickIdle(hit, ndc);
      }
    });
    el.addEventListener('pointerdown', (e) => {
      this.pressPt = { x: e.clientX, y: e.clientY };
      // 選んだ物を掴んで動かす（家具・外構の道具が受け取る）。カメラ操作より先に判定
      if (e.button === 0 && this.onDragStart && this.navMode !== 'walk') {
        const r = el.getBoundingClientRect();
        const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        // ハンドル（回転・幅・軒の出の印）の上で押したときは、その印の位置を押した点にする（奥の面に当てると、面の高さの分だけ滑る面がずれる）。
        // それ以外は押した面そのもの（窓ガラスも含む）の点。pickPoint はガラスを飛ばして奥の床に当たるので、窓を掴めない
        const hd = this.pickHandle(ndc);
        const p = hd ? hd.pos.clone() : (this.pickHit(ndc)?.point ?? this.pickPoint(ndc));
        if (p && this.onDragStart(p, ndc)) {
          this.drag = { y: p.y, sx: e.clientX, sy: e.clientY, moved: false, last: p.clone() };
          this.controls.enabled = false;
          el.setPointerCapture(e.pointerId);
          el.style.cursor = 'grabbing';
          return;
        }
      }
      if (this.navMode === 'pan') el.style.cursor = 'grabbing';
      const rotates = (this.navMode === 'orbit' && e.button === 0) || (this.navMode === 'pan' && e.button === 2);
      // 室内に立っているときの「回す」は、その場で見回す（首を振る）。先の点を軸に回ると、カメラが壁を突き抜けて外へ出る
      if (this.navMode !== 'walk' && rotates && (this.lookHere || this.standingInside())) {
        this.lookHere = true;
        this.controls.enabled = false;
      }
      if (this.navMode === 'walk' || this.lookHere) {
        this.walkPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.walkPinch = null;
        el.setPointerCapture(e.pointerId);
        el.style.cursor = 'grabbing';
        this.anim = null;
        return;
      }
      // 回す軸は、押した所にある物（家・敷地の地面）。何も無い所を押したら家のまん中（orbitRules.ts）。
      // 遠くの点を軸に回ると、家が大きく振られて画面から出ていく
      if (rotates) this.beginOrbit(e.clientX, e.clientY);
    });
    // ホバー: 選べる物（家具・外構の物・扉・シャッター・窓）の上ではカーソルを手の形に（CAD のように「触れる物」が分かる）。100ms に 1 回だけ当たり判定
    let hoverAt = 0;
    el.addEventListener('pointermove', (e) => {
      this.lastPtr = { x: e.clientX, y: e.clientY };
      if (this.drag) {
        const d = this.drag;
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) d.moved = true;
        this.dragMods = { shift: e.shiftKey, alt: e.altKey };
        const p = this.planePoint(e.clientX, e.clientY, d.y);
        if (p) {
          d.last.copy(p);
          const r = el.getBoundingClientRect();
          this.onDragMove?.(p, new THREE.Vector2(((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, -((e.clientY - r.top) / Math.max(1, r.height)) * 2 + 1));
        }
        return;
      }
      // カメラ操作が始まった（ボタンを押したまま 3px 以上動かした）ら、外観の 2 点透視のシフトを解く。
      // 押しただけ（クリック）では解かない: クリックの当たり判定が見えている絵とずれないように（start で解いていた頃は外観で窓・屋根を選べなかった）
      if (e.buttons !== 0 && this.pressPt && this.camera.shiftY && this.navMode !== 'walk' && Math.hypot(e.clientX - this.pressPt.x, e.clientY - this.pressPt.y) > 3) {
        this.dropShift();
        this._dirty = true;
      }
      if (e.buttons !== 0) return;
      const now = performance.now();
      if (now - hoverAt < 100) return;
      hoverAt = now;
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      if (this.navMode === 'walk') {
        // 歩いているとき: クリックで動く物（戸・シャッター）の上では手の形にして、「押せる」と分かるようにする
        const d = this.cut ? null : this.doorAt(ndc);
        const want = d ? 'pointer' : 'grab';
        if (el.style.cursor !== want) el.style.cursor = want;
        if (this.hoverDoor !== (d?.info.id ?? null)) {
          this.hoverDoor = d?.info.id ?? null;
          this.onWalkHover?.(d ? { kind: d.info.kind, open: ((d.group.userData.frac as number | undefined) ?? d.info.staticOpen) > 0.5 } : null);
        }
        return;
      }
      // ハンドルの上は常に「掴める」
      if (this.handles.length && this.pickHandle(ndc)) {
        if (el.style.cursor !== 'pointer') el.style.cursor = 'pointer';
        return;
      }
      const hit = this.pickHit(ndc);
      const k = hit?.matKey ?? '';
      const touchable = !!hit && (hit.group === 'furniture' || (hit.group === 'landscape' && k.startsWith('x.')) || k.startsWith('int.stairs') || (!this.cut && /^(ext|int)\.(door|glass\w*|shutter|frame)/.test(k)));
      const want = touchable ? 'pointer' : this.navMode === 'pan' ? 'grab' : '';
      if (el.style.cursor !== want) el.style.cursor = want;
    });
    el.addEventListener('pointermove', (e) => {
      if (this.navMode !== 'walk' && !this.lookHere) return;
      const prev = this.walkPtrs.get(e.pointerId);
      if (!prev) return;
      this.walkPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.walkPtrs.size >= 2) {
        // 2 本指: 開くと前進、閉じると後退
        const pts = [...this.walkPtrs.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.walkPinch != null) this.walkImpulse.addScaledVector(this.forwardFlat(), (d - this.walkPinch) * 0.012);
        this.walkPinch = d;
        return;
      }
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      // 画面を掴んで回す感覚: 右へドラッグすると景色が右へ流れ、視線は左へ
      const k = (0.0032 * this.camera.fov) / 55;
      // 回転表示のまま室内を見回すときは、見上げ・見下ろしを控えめに（天井だけ・床だけの絵にしない）
      this.lookBy(dx * k, dy * k, this.lookHere && this.navMode !== 'walk' ? ROOM_LOOK : undefined);
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      this.controls.enabled = true;
      el.style.cursor = '';
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // 取得していないときは何もしない
      }
      const p = this.planePoint(e.clientX, e.clientY, d.y) ?? d.last;
      this.dragMods = { shift: e.shiftKey, alt: e.altKey };
      const r = el.getBoundingClientRect();
      this.setDragLabel(null);
      this.onDragEnd?.(p, d.moved, new THREE.Vector2(((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1, -((e.clientY - r.top) / Math.max(1, r.height)) * 2 + 1));
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    const endPtr = (e: PointerEvent) => {
      this.pressPt = null;
      this.walkPtrs.delete(e.pointerId);
      if (this.walkPtrs.size < 2) this.walkPinch = null;
      if (this.lookHere && this.walkPtrs.size === 0) {
        // その場の見回しが終わった: カメラ操作を戻す
        this.lookHere = false;
        if (this.navMode !== 'walk' && !this.drag) this.controls.enabled = true;
        el.style.cursor = '';
      }
      if (this.navMode === 'pan') el.style.cursor = 'grab';
      if (this.navMode === 'walk') el.style.cursor = this.walkPtrs.size ? 'grabbing' : 'grab';
    };
    el.addEventListener('pointerup', endPtr);
    el.addEventListener('pointercancel', endPtr);
    window.addEventListener('pointerup', () => {
      if (this.navMode === 'pan' && this.walkPtrs.size === 0) el.style.cursor = 'grab';
    });
    el.addEventListener(
      'wheel',
      (e) => {
        if (this.navMode !== 'walk') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.wheelZoom(e);
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        // ホイール 1 目盛りで約 0.6m 前進（なめらかに進む）
        const step = -e.deltaY * (e.deltaMode === 1 ? 0.2 : 0.006);
        this.walkImpulse.addScaledVector(this.forwardFlat(), step);
        this.anim = null;
      },
      { passive: false, capture: true },
    );
    // 操作を始めたら飛行中の構図移動は止める。外観の 2 点透視のシフト（shiftY）はここでは解かない:
    // start は押した瞬間に来るので、クリックの当たり判定（pointerdown / pointerup）が見えている絵と上下にずれ、
    // 外観で窓や屋根をクリックすると別の所（下の壁など）を選んでいた。シフトはカメラ操作で実際に動かし始めたときに解く（pointermove）
    this.controls.addEventListener('start', () => {
      this.anim = null;
      this.guide.gestureStart();
    });

    this.scene.add(this.root);
    this.selGroup.name = 'selection';
    this.scene.add(this.selGroup);
    this.handleGroup.name = 'handles';
    this.scene.add(this.handleGroup);
    this.dimGroup.name = 'dims';
    this.scene.add(this.dimGroup);
    for (const g of Object.values(this.groups)) this.root.add(g);
    // 地形は周辺環境（context）の子: 日照ステップ以外で context を隠すと一緒に隠れる。解析の遮蔽物は groups.terrain を別の種別で焼き込む
    this.groups.context.add(this.groups.terrain);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = SHADOW_BIAS;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 3;
    // 照り返しは下から上へ（HemisphereLight は position の向きが「空」側）
    this.bounce.position.set(0, -1, 0);
    this.scene.add(this.sun, this.sun.target, this.hemi, this.bounce);

    this.registry = firstRegistry(design);
    // 実写の空は、図面を読んでいる間に先に読み込んでおく（外観が立ち上がった最初のコマから雲のある空にする）
    void loadHdri(design.timeOfDay);
    // 実写テクスチャを読み込んだら、マテリアルを作り直して差し替える（もう読めていれば、上の材料が実写で作られている: prepareViewer.ts）
    if (!photoTexturesSettled())
      this.loads.track(
        preloadPhotoTextures().then(() => {
          clearMaterialCache();
          this.setDesign({ ...this.design });
        }),
      );

    this.composer = new EffectComposer(this.renderer);
    this.applyViewMode();
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 1, 1);
    this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.2, scale: 1.2 });
    this.gtao.blendIntensity = 0.85;
    // 葉のカード（葉の絵を貼った透過の板）は陰影の計算から外す。板の四角い輪郭のまま陰が付き、室内の鉢植えの木のまわりの壁に
    // 白い破片のような模様が出ていた（外の木でも、壁際で同じ模様になる）
    const gt = this.gtao as unknown as { _overrideVisibility: () => void; _visibilityCache: THREE.Object3D[]; scene: THREE.Scene };
    const baseOverride = gt._overrideVisibility.bind(gt);
    gt._overrideVisibility = () => {
      baseOverride();
      // 影の板・間接照明の光の面は、形ではない。入れると、その面が床・壁の手前の板として計算され、白い板や黒い粒になる
      const flatOff = focusOn('cleanShade');
      gt.scene.traverse((o) => {
        // 図の札・印（userData.noAO。日照の太陽の通り道など）も陰影の計算に入れない
        if (o.visible && (o.userData.noAO || (flatOff && (o.userData.decal || String(o.userData.matKey ?? '').startsWith('f.coveGlow'))) || ((o as THREE.Mesh).isMesh && String(o.userData.matKey ?? '').startsWith('l.leaf')))) {
          o.visible = false;
          gt._visibilityCache.push(o);
        }
      });
    };
    this.composer.addPass(this.gtao);
    // 光のにじみ: とても明るい所（窓の外の空・日なた・照明）だけが、まわりへ少しあふれる。写真のレンズと同じで、
    // 「光っている」ことが伝わる（にじみが無いと、照明も窓もただの白い面に見える）
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), this.look.bloom, this.look.bloomRadius, this.look.bloomThreshold);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    // 仕上げの階調: 周辺を少し落として視線を中央へ集め、中間の明暗をわずかに立てる（建築写真の現像と同じ手順）
    this.grade = new ShaderPass(GRADE_SHADER);
    this.composer.addPass(this.grade);
    this.smaa = new SMAAPass();
    this.composer.addPass(this.smaa);
    // 小さい絵: 止まった絵を描く先と同じ形式（形式が違うと、描画の側の準備を使い回せない）
    const drawn = new Set<string>();
    const small = () => {
      if (!this.warmRT) {
        this.warmRT = this.composer.readBuffer.clone();
        this.warmRT.setSize(16, 9);
      }
      return this.warmRT;
    };
    this.gate = new ShaderGate(this.renderer, drawn, small);
    this.warmGate = new ShaderGate(this.renderer, drawn, small);
    this.still = new StillFrame(this.renderer, this.composer);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
    this.bindKeys();
    this.loop();
  }

  navMode: 'orbit' | 'pan' | 'walk' = 'orbit';
  /** 左ドラッグの操作: 回転（orbit）、画面を掴んで移動（pan）、目線で歩く（walk: ドラッグで見回し・ホイールで前後） */
  setNavMode(mode: 'orbit' | 'pan' | 'walk') {
    const prev = this.navMode;
    this.navMode = mode;
    if (prev === 'walk' && mode !== 'walk') {
      this.closeAutoDoors();
      this.clearBob();
      this.turnVel = 0;
      this.bodyYaw = null;
      if (this.fovBeforeWalk != null) this.fovTo = this.fovBeforeWalk;
      this.fovBeforeWalk = null;
    }
    const M = THREE.MOUSE;
    const T = THREE.TOUCH;
    this.walkPtrs.clear();
    this.walkPinch = null;
    if (mode === 'walk') {
      this.controls.enabled = false;
      this.anim = null;
      if (this.camera.shiftY) {
        this.camera.shiftY = 0;
        this.camera.updateProjectionMatrix();
      }
      this.enterEyeLevel();
      if (prev !== 'walk') {
        this.fovBeforeWalk = this.fovTo ?? this.camera.fov;
        this.fovTo = this.walkWide ? Viewer.WALK_FOV_WIDE : Viewer.WALK_FOV;
      }
      this.renderer.domElement.style.cursor = 'grab';
      // 立った所のすぐ前に閉じた戸があれば開ける（歩き始めが戸の板のどアップにならないように）
      this.autoDoors();
      this.onWalkChange?.();
      return;
    }
    this.controls.enabled = true;
    if (prev === 'walk') {
      // 注視点を目の前 3m に置き、そのまま回転・移動に移れるようにする
      this.controls.target.copy(this.camera.position).addScaledVector(this.forwardFlat(), 3);
      this.controls.target.y = this.camera.position.y - 0.3;
      this.controls.update();
    }
    if (mode === 'pan') {
      this.controls.mouseButtons = { LEFT: M.PAN, MIDDLE: M.DOLLY, RIGHT: M.ROTATE };
      this.controls.touches = { ONE: T.PAN, TWO: T.DOLLY_ROTATE };
    } else {
      this.controls.mouseButtons = { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN };
      this.controls.touches = { ONE: T.ROTATE, TWO: T.DOLLY_PAN };
    }
    this.renderer.domElement.style.cursor = mode === 'pan' ? 'grab' : '';
    if (prev === 'walk') this.onWalkChange?.();
  }

  /** 目線モードの画角を切り替える（通常 ⇄ 引きの広角）。歩いている途中でも、なめらかに切り替わる */
  setWalkWide(on: boolean) {
    this.walkWide = on;
    if (this.navMode === 'walk') this.fovTo = on ? Viewer.WALK_FOV_WIDE : Viewer.WALK_FOV;
    this.dirty = true;
    this.onWalkChange?.();
  }

  /** 歩くときの揺れを足している分を戻す（別の構図へ飛ぶ・目線モードを抜けるとき） */
  private clearBob(restore = true) {
    if (restore) this.camera.position.sub(this.bob);
    this.bob.set(0, 0, 0);
    this.bobAmp = 0;
  }

  /** 画角の切り替えを数コマかけて消化する（約 0.25 秒） */
  private stepFov(dt: number) {
    if (this.fovTo == null) return;
    if (this.anim) return;
    const d = this.fovTo - this.camera.fov;
    if (Math.abs(d) < 0.05) {
      this.camera.fov = this.fovTo;
      this.fovTo = null;
    } else this.camera.fov += d * (1 - Math.exp(-dt / 0.09));
    this.camera.updateProjectionMatrix();
    this.camMoved();
  }

  /** 目線モードの現在地（地図用）: 位置・向き（+x を 0、+z へ向かって増える角度）・いる階・部屋名 */
  walkPose(): { x: number; z: number; dirX: number; dirZ: number; level: number; room: string | null; inside: boolean } | null {
    if (!this.state) return null;
    const p = this.camera.position;
    const f = this.forwardFlat();
    const at = this.roomAtCamera();
    let level = at?.ri.floor.level ?? 0;
    if (!at) {
      // 部屋の外（屋外・階段の途中）: 目の高さから、いちばん近い階
      let best = Infinity;
      for (const ri of this.state.meta.rooms) {
        const d = Math.abs(p.y - this.eyeHeight - ri.floorY);
        if (d < best) {
          best = d;
          level = ri.floor.level;
        }
      }
    }
    return { x: p.x - this.bob.x, z: p.z - this.bob.z, dirX: f.x, dirZ: f.z, level, room: at ? at.ri.room.name || null : null, inside: !!at };
  }

  /**
   * 目線モードで、地図の点へ移動する（その場所に立って、その目線になる）。
   * @param level 階（部屋の中の点なら、その階の床に立つ。屋外は地面）
   * 向きは、部屋の中ならその部屋の広いほう（部屋の中心）へ、屋外なら建物のほうへ向ける
   */
  walkGoto(x: number, z: number, level: number) {
    const st = this.state;
    if (!st) return;
    if (this.navMode !== 'walk') return;
    this.clearBob();
    let floorY = 0;
    let look: THREE.Vector3 | null = null;
    let hit: RoomInfo | null = null;
    for (const ri of st.meta.rooms) {
      if (ri.floor.level !== level || ri.room.type === 'void' || ri.poly.length < 3) continue;
      if (!pointInPolygon({ x, y: z }, ri.poly)) continue;
      if (!hit || ri.room.area < hit.room.area) hit = ri;
    }
    if (hit) {
      floorY = hit.floorY;
      if (Math.hypot(hit.center.x - x, hit.center.z - z) > 0.7) look = new THREE.Vector3(hit.center.x, 0, hit.center.z);
    } else {
      const c = st.meta.bbox.getCenter(new THREE.Vector3());
      look = new THREE.Vector3(c.x, 0, c.z);
    }
    const pos = new THREE.Vector3(x, floorY + this.eyeHeight, z);
    const dir = look ? look.setY(pos.y).sub(pos) : this.forwardFlat();
    if (dir.lengthSq() < 1e-6) dir.copy(this.forwardFlat());
    dir.normalize();
    this.walkVel.set(0, 0, 0);
    this.walkImpulse.set(0, 0, 0);
    this.bodyYaw = null;
    this.closeAutoDoors();
    this.fovTo = null;
    this.flyTo({ pos, target: pos.clone().addScaledVector(dir, 3), fov: this.walkWide ? Viewer.WALK_FOV_WIDE : Viewer.WALK_FOV }, 700);
  }

  /** ボタンでのズーム（k < 1 で近づく）。画面のまん中へ、ホイールと同じ決まりで寄る／引く */
  zoomBy(k: number) {
    this.anim = null;
    if (this.navMode === 'walk') {
      // 目線モードでは前後に歩く
      this.walkImpulse.addScaledVector(this.forwardFlat(), k < 1 ? 1.2 : -1.2);
      return;
    }
    if (this.camera.shiftY) this.dropShift();
    const r = this.renderer.domElement.getBoundingClientRect();
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, k < 1 ? -1.4 : 1.4);
  }

  /** クリックした点を受け取る（家具を置く・選ぶモード）。null で通常（扉の開閉 → onPickIdle） */
  onPick: ((p: THREE.Vector3, ndc?: THREE.Vector2) => void) | null = null;
  /** 道具を開いていないときのクリック（扉・シャッターでなければ呼ばれる）: クリックした物をそのまま選んで直す */
  onPickIdle: ((hit: PickHit, ndc: THREE.Vector2) => boolean) | null = null;
  /**
   * 選んだ物を掴んで動かす（家具・外構の道具）。押した点で true を返すとカメラ操作を止め、
   * 押した点と同じ高さの水平面に沿った点を move / end に渡す（end の moved は 3px 以上動いたか）
   */
  onDragStart: ((p: THREE.Vector3, ndc: THREE.Vector2) => boolean) | null = null;
  onDragMove: ((p: THREE.Vector3, ndc: THREE.Vector2) => void) | null = null;
  onDragEnd: ((p: THREE.Vector3, moved: boolean, ndc: THREE.Vector2) => void) | null = null;
  private drag: { y: number; sx: number; sy: number; moved: boolean; last: THREE.Vector3 } | null = null;
  /** ドラッグ中の修飾キー（Shift = 細かく／自由、Alt = 格子に止めない）。道具が move の中で読む */
  dragMods = { shift: false, alt: false };
  /** 選んだ物の足元の枠（CAD の選択表示）。撮影には写さない */
  private selGroup = new THREE.Group();
  /** CAD のハンドル（回転・大きさ・軒の出・勾配を掴む印）。画面上の大きさは一定。撮影には写さない */
  private handleGroup = new THREE.Group();
  private handles: Handle3D[] = [];
  private dragLabelEl: HTMLDivElement | null = null;
  /** 寸法線: 線は 3D（物の手前でも見える）、札は HTML で毎コマ位置を合わせる。撮影には写さない */
  private dimGroup = new THREE.Group();
  private dimLabels: { el: HTMLDivElement; p: THREE.Vector3; a: THREE.Vector3; b: THREE.Vector3; gap: boolean }[] = [];
  /** 寸法の札で数値（mm）を打ったとき。道具（家具・窓戸）が設定する */
  onDimEdit: ((id: string, valueMm: number) => void) | null = null;
  private lastPtr = { x: 0, y: 0 };
  /** ボタンを押した位置（カメラ操作が始まったかの判定: 3px 以上動いたら 2 点透視のシフトを解く） */
  private pressPt: { x: number; y: number } | null = null;

  /** world の点 → キャンバス上の画素（左上原点） */
  toScreen(p: THREE.Vector3): { x: number; y: number } {
    const r = this.renderer.domElement.getBoundingClientRect();
    const q = p.clone().project(this.camera);
    return { x: ((q.x + 1) / 2) * r.width, y: ((1 - q.y) / 2) * r.height };
  }
  /** 画面の点（NDC）→ キャンバス上の画素 */
  ndcToScreen(ndc: THREE.Vector2): { x: number; y: number } {
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: ((ndc.x + 1) / 2) * r.width, y: ((1 - ndc.y) / 2) * r.height };
  }
  /** 画面の点から、anchor を通りカメラに正対する鉛直面との交点（高さ方向のドラッグ用: 勾配・パラペット・高さ） */
  verticalPoint(ndc: THREE.Vector2, anchor: THREE.Vector3): THREE.Vector3 | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const n = this.camera.getWorldDirection(new THREE.Vector3());
    n.y = 0;
    if (n.lengthSq() < 1e-6) n.set(0, 0, 1);
    n.normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, anchor);
    const p = new THREE.Vector3();
    return rc.ray.intersectPlane(plane, p) ? p : null;
  }
  /** 屋根のいちばん高い所（m） */
  roofTopY(): number {
    return this.state?.roof.maxY ?? 0;
  }
  /** ハンドルを出す（null で消す）。選んだ物の枠（setSelection）とは別に管理 */
  setHandles(handles: Handle3D[] | null) {
    clearGroup(this.handleGroup);
    this.handles = handles ? handles.slice() : [];
    if (this.handles.length) {
      const r = this.renderer.domElement.getBoundingClientRect();
      // sizeAttenuation=false のスプライトは scale 1 ≒ 距離 1 の world 1m。画面の高さに対する比で画素数を決める
      const px = 20;
      const s = ((2 * px) / Math.max(1, r.height)) / Math.max(0.1, this.camera.projectionMatrix.elements[5]);
      for (const hd of this.handles) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: handleTexture(hd.kind, !!hd.on), sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true }));
        sp.scale.set(s, s, 1);
        sp.position.copy(hd.pos);
        sp.renderOrder = 1000;
        sp.userData.noShadow = true;
        sp.userData.handleId = hd.id;
        this.handleGroup.add(sp);
      }
    }
    this.dirty = true;
  }
  /** 画面の点の近く（radiusPx 以内）にあるハンドル。いちばん近いもの */
  pickHandle(ndc: THREE.Vector2, radiusPx = 14): Handle3D | null {
    if (!this.handles.length) return null;
    const s = this.ndcToScreen(ndc);
    let best: { h: Handle3D; d: number } | null = null;
    for (const hd of this.handles) {
      const q = this.toScreen(hd.pos);
      const d = Math.hypot(q.x - s.x, q.y - s.y);
      if (d <= radiusPx && (!best || d < best.d)) best = { h: hd, d };
    }
    return best?.h ?? null;
  }
  /** ドラッグ中にカーソルのそばに出す寸法の表示（「幅 2.10 m」「15°」）。null で消す */
  setDragLabel(text: string | null) {
    const host = this.renderer.domElement.parentElement;
    if (!host) return;
    if (!this.dragLabelEl) {
      this.dragLabelEl = document.createElement('div');
      this.dragLabelEl.className = 'drag-label';
      host.appendChild(this.dragLabelEl);
    }
    const el = this.dragLabelEl;
    if (!text) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.textContent = text;
    const r = host.getBoundingClientRect();
    el.style.left = `${this.lastPtr.x - r.left + 16}px`;
    el.style.top = `${this.lastPtr.y - r.top - 30}px`;
  }

  /** 寸法線を出す（null で消す）。選んだ物の枠・ハンドルとは別に管理 */
  setDimLines(lines: DimLine3D[] | null) {
    clearGroup(this.dimGroup);
    for (const l of this.dimLabels) l.el.remove();
    this.dimLabels = [];
    const host = this.renderer.domElement.parentElement;
    if (lines && lines.length && host) {
      const up = new THREE.Vector3(0, 1, 0);
      const byKind: Record<'size' | 'gap', number[]> = { size: [], gap: [] };
      for (const l of lines) {
        const dir = l.b.clone().sub(l.a);
        const len = dir.length();
        if (len < 1e-4) continue;
        dir.divideScalar(len);
        // 端の印は線と直交（水平の線は水平面の中、鉛直の線は x 向き）
        const perp = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3().crossVectors(dir, up).normalize();
        const t = 0.07;
        const pos = byKind[l.kind ?? 'size'];
        const push = (p: THREE.Vector3, q: THREE.Vector3) => pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
        push(l.a, l.b);
        push(l.a.clone().addScaledVector(perp, -t), l.a.clone().addScaledVector(perp, t));
        push(l.b.clone().addScaledVector(perp, -t), l.b.clone().addScaledVector(perp, t));
        const el = document.createElement('div');
        el.className = `dim-label${(l.kind ?? 'size') === 'gap' ? ' gap' : ''}${l.editable ? ' editable' : ''}`;
        el.textContent = l.label;
        if (l.editable) {
          el.title = 'クリックして数値（mm）を打つと、その距離に動きます';
          el.addEventListener('pointerdown', (e) => e.stopPropagation());
          el.addEventListener('click', (e) => {
            e.stopPropagation();
            this.editDimLabel(el, l);
          });
        }
        host.appendChild(el);
        this.dimLabels.push({ el, p: l.a.clone().add(l.b).multiplyScalar(0.5), a: l.a.clone(), b: l.b.clone(), gap: (l.kind ?? 'size') === 'gap' });
      }
      for (const kind of ['size', 'gap'] as const) {
        if (!byKind[kind].length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(byKind[kind], 3));
        const ln = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: kind === 'gap' ? 0x2d6cdf : 0x1f2326, depthTest: false, transparent: true, opacity: 0.92 }));
        ln.renderOrder = 999;
        ln.userData.noShadow = true;
        this.dimGroup.add(ln);
      }
      this.updateDimLabels();
    }
    this.dirty = true;
  }
  /** 札の中で数値を打つ（Enter で確定・Esc／外をクリックでやめる） */
  private editDimLabel(el: HTMLDivElement, l: DimLine3D) {
    if (el.querySelector('input')) return;
    const text = el.textContent ?? '';
    const cur = parseInt((l.label.match(/[\d,]+/)?.[0] ?? '').replace(/,/g, ''), 10);
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '10';
    input.value = Number.isFinite(cur) ? String(cur) : '';
    // Enter で確定・Esc／外をクリックでやめる。input を外すと Chrome は blur を同期で投げるので、二重に片付けない
    let finished = false;
    const done = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const val = +input.value;
      try {
        input.remove();
      } catch {
        /* blur の中で先に外れていた */
      }
      el.textContent = text;
      if (commit && Number.isFinite(val)) this.onDimEdit?.(l.id, val);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') done(true);
      else if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(false));
    el.textContent = '';
    el.appendChild(input);
    input.focus();
    input.select();
  }
  /**
   * 札を 3D の位置に合わせる（毎コマ）。カメラの後ろ・画面の外は隠す。
   * 物の寸法（W・D・H）の札は、遠くて線が 36px に満たないとき（札どうしが重なるだけ）も隠す。壁までの距離（青）は数値を打つ札なので短くても出す
   */
  private updateDimLabels() {
    if (!this.dimLabels.length) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const toPx = (v: THREE.Vector3) => {
      const q = v.clone().project(this.camera);
      return { x: ((q.x + 1) / 2) * r.width, y: ((1 - q.y) / 2) * r.height, z: q.z };
    };
    for (const { el, p, a, b, gap } of this.dimLabels) {
      const q = toPx(p);
      const pa = toPx(a);
      const pb = toPx(b);
      const long = gap || Math.hypot(pa.x - pb.x, pa.y - pb.y) >= 36 || pa.z >= 1 || pb.z >= 1;
      const vis = q.z < 1 && q.x >= -0.05 * r.width && q.x <= 1.05 * r.width && q.y >= -0.05 * r.height && q.y <= 1.05 * r.height && long;
      el.hidden = !vis;
      if (!vis) continue;
      el.style.left = `${q.x}px`;
      el.style.top = `${q.y}px`;
    }
  }

  /** 画面上の点の下に何があるか（扉・屋根・天井は透かさず、いちばん手前の面）。何も無ければ地面の点 */
  /** 画面の点から、高さ y の水平面との交点（ドラッグで物を滑らせる面） */
  private planePoint(cx: number, cy: number, y: number): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / Math.max(1, r.width)) * 2 - 1, -((cy - r.top) / Math.max(1, r.height)) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const p = new THREE.Vector3();
    return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p) ? p : null;
  }

  /**
   * 選んだ物の足元の枠（CAD の選択表示）: world の多角形（m。凸な四角・円を想定）。橙の線と薄い塗りを、物の手前でも見えるように描く。null で消す。
   * edge = 線だけ（造作の正面に出すとき。塗ると、素材の色が分からない）
   */
  setSelection(points: THREE.Vector3[] | null, edge = false) {
    clearGroup(this.selGroup);
    if (points && points.length >= 3) {
      const pts = points.map((p) => p.clone().setY(p.y + (edge ? 0 : 0.02)));
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: edge ? 0x1f6fb2 : 0xff7a1a, depthTest: false, transparent: true, opacity: 0.95 }));
      line.renderOrder = 999;
      const pos: number[] = [];
      for (let i = 1; i + 1 < pts.length; i++) pos.push(pts[0].x, pts[0].y, pts[0].z, pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const fill = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.16, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
      fill.renderOrder = 998;
      for (const o of [line, fill]) {
        o.userData.noShadow = true;
        o.castShadow = false;
        o.receiveShadow = false;
      }
      if (edge) {
        g.dispose();
        fill.material.dispose();
        this.selGroup.add(line);
      } else this.selGroup.add(fill, line);
    }
    this.dirty = true;
  }

  pickHit(ndc: THREE.Vector2): PickHit | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const shown = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return (o as THREE.Mesh).isMesh === true;
    };
    const groups: [PickHit['group'], THREE.Object3D][] = [
      ['building', this.groups.building],
      ['furniture', this.groups.furniture],
      ['landscape', this.groups.landscape],
      ['roof', this.groups.roof],
      ['cut', this.groups.cut],
    ];
    const hits = rc.intersectObjects(groups.map((g) => g[1]), true).filter((x) => shown(x.object) && x.distance > 0.05 && !x.object.userData.noShadow);
    for (const x of hits) {
      const key = String(x.object.userData.matKey ?? '');
      // 外部の実物モデル（観葉植物など）はキーが無い。家具扱い
      let group: PickHit['group'] | null = null;
      for (let o: THREE.Object3D | null = x.object; o && !group; o = o.parent) {
        // 模型・断面の表示の中身は、切って作り直した建物・屋根・家具。元のグループとして返す（道具のクリック判定が通常表示と同じになる）
        if (o.parent === this.groups.cut) group = o.name === 'cut-roof' ? 'roof' : o.name === 'cut-furniture' ? 'furniture' : o.name === 'cut-building' || o.name.startsWith('cutdoor') ? 'building' : 'cut';
        else group = groups.find((g) => g[1] === o)?.[0] ?? null;
      }
      if (!group) continue;
      return { group, matKey: key, point: x.point.clone(), normal: x.face ? x.face.normal.clone().transformDirection(x.object.matrixWorld) : new THREE.Vector3(0, 1, 0), distance: x.distance };
    }
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = new THREE.Vector3();
    return rc.ray.intersectPlane(ground, p) ? { group: 'ground', matKey: '', point: p, normal: new THREE.Vector3(0, 1, 0), distance: p.distanceTo(this.camera.position) } : null;
  }

  /** 画面上の点（NDC）の下にある「床」の点（屋根・壁・天井は透かす。家具の天板はその下の床の高さに落とす）。床が無ければ null */
  pickFloorPoint(ndc: THREE.Vector2): THREE.Vector3 | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const shown = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return (o as THREE.Mesh).isMesh === true;
    };
    const hits = rc.intersectObjects([this.groups.building, this.groups.furniture, this.groups.cut], true).filter((x) => shown(x.object) && x.distance > 0.05);
    const floorLike = /^int\.(floor|wetFloor|entranceFloor|tatami|slab)|^ext\.(balcony|terrace|concrete)|^l\.(deck|paving)/;
    const h = hits.find((x) => floorLike.test(String(x.object.userData.matKey ?? '')));
    if (h) return h.point.clone();
    // 家具の上: その真下の床（同じ x/z）
    const fh = hits.find((x) => String(x.object.userData.matKey ?? '').startsWith('f.'));
    if (fh) return fh.point.clone();
    return null;
  }

  /** 画面上の点（NDC）の下にある床・家具の点（ワールド座標）。屋根・天井は透かして、その下の床を探す */
  pickPoint(ndc: THREE.Vector2): THREE.Vector3 | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const shown = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return (o as THREE.Mesh).isMesh === true;
    };
    const hits = rc.intersectObjects([this.groups.building, this.groups.furniture, this.groups.cut], true).filter((x) => shown(x.object) && x.distance > 0.05);
    // 上向きの面（床・家具の天板）か家具の面。下向きの面（天井）は飛ばす
    const h = hits.find((x) => {
      const k = String(x.object.userData.matKey ?? '');
      if (k.startsWith('ext.glass') || k.startsWith('int.ceiling') || k.startsWith('ext.soffit') || k === 'ext.canopy:soffit') return false;
      return true;
    });
    if (h) return h.point.clone();
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = new THREE.Vector3();
    return rc.ray.intersectPlane(ground, p) ? p : null;
  }

  /** 外構（敷地・道路・植栽・隣家・手で置いた物）を作って landscape のグループに入れる */
  private addLandscape(model: BuildingModel, meta: BuildingMeta, ext: ExteriorStyle, resolve: (k: string) => THREE.Material, old: THREE.Object3D[] = []): { site: SiteInfo; plan: LandscapePlan } {
    const planExt = planExteriorOf(model);
    const lopts = { light: this.lowPower, eavesMm: this.design.eaves };
    const key = this.reusing() ? partsKey([meta, ext, model.site, planExt, model.siteLevels, lopts]) : '';
    const was = this.landKept;
    if (key && was?.key === key && old.length) {
      this.groups.landscape.add(...old);
      this.registry.apply(this.groups.landscape);
      this.cullTown();
      this.updateTownCasters();
      return was;
    }
    // 街並みだけ同じなら、街並みは残して敷地の中だけを作り直す
    const land = buildLandscape(meta, ext, model.site, planExt, model.siteLevels, { ...lopts, keptTown: key && old.length ? was?.townKey : undefined });
    const keepTown = !!land.townSame;
    const townObjs = new Set<THREE.Object3D>(keepTown ? [...this.town.flatMap((t) => [t.g, t.flat]), ...(this.townRoads ? [this.townRoads] : [])] : []);
    disposeParts(old.filter((o) => !townObjs.has(o)));
    this.landKept = key ? { key, townKey: land.townKey, site: land.site, plan: land.plan } : null;
    const landG = land.parts.base.build(resolve, { name: 'landscape', castShadow: false });
    this.groups.landscape.add(landG);
    // 高さのある添景（塀・生垣・手で置いた物）は 1 つずつ: 断面では、切った手前の物だけを隠す
    this.siteProps = [];
    for (const pr of land.parts.props) {
      if (pr.mb.isEmpty()) continue;
      const g = pr.mb.build(resolve, { name: 'prop', castShadow: false });
      this.groups.landscape.add(g);
      this.siteProps.push({ g, box: pr.box });
    }
    // 擁壁・階段（敷地の高低差）は影を落とす
    const wallsG = land.walls.isEmpty() ? null : land.walls.build(resolve, { name: 'walls', castShadow: true });
    if (wallsG) this.groups.landscape.add(wallsG);
    // 傾斜地（敷地の中の地形）: 地面と擁壁は日照の解析の遮蔽物（坂の上の地面・擁壁の影）。地面も影を落とす
    if (land.terrain) {
      const mark = (o: THREE.Object3D) => o.traverse((c) => {
        if ((c as THREE.Mesh).isMesh) c.userData.siteRelief = true;
      });
      if (wallsG) mark(wallsG);
      landG.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh && m.userData.matKey === 'l.ground') {
          m.userData.siteRelief = true;
          m.castShadow = true;
        }
      });
    }
    // 植栽も 1 つずつ（木と、その足もとの景石・下草で 1 組）: 断面・輪切りでは、切った手前で室内を隠す木だけを隠す
    const treesG = new THREE.Group();
    treesG.name = 'trees';
    this.plants = [];
    for (const pl of land.parts.plants) {
      if (rootedOverBasement(pl, meta)) continue;
      if (pl.mb.isEmpty()) continue;
      const g = pl.mb.build(resolve, { name: 'plant' });
      treesG.add(g);
      this.plants.push({ g, x: pl.x, z: pl.z, r: pl.r, top: pl.top });
    }
    this.groups.landscape.add(treesG);
    // 想定の街並み: 区画ごとに 1 つのまとまり（家・塀・生垣・木・車＋区画の地面）。カメラの前に入る区画は丸ごと隠す
    if (keepTown) {
      this.groups.landscape.add(...townObjs);
      for (const o of townObjs) this.registry.apply(o);
    } else {
      this.town = [];
      this.townRoads = null;
    }
    for (const t of land.town.lots) {
      const g = t.mb.build(resolve, { name: 'town', castShadow: false });
      const flat = t.flat.build(resolve, { name: 'townFlat', castShadow: false });
      this.groups.landscape.add(g, flat);
      this.town.push({ g, flat, box: t.box, solid: t.solid, trees: t.trees, cast: false });
    }
    if (!land.town.roads.isEmpty()) {
      this.townRoads = land.town.roads.build(resolve, { name: 'townRoads', castShadow: false });
      this.groups.landscape.add(this.townRoads);
    }
    this.cullTown();
    this.updateTownCasters();
    // 遠景の木立（地平線まで何もない地面にしない）
    this.distantBand = distantTreeBand((land.site.min.x + land.site.max.x) / 2, (land.site.min.y + land.site.max.y) / 2);
    this.groups.landscape.add(this.distantBand);
    return land;
  }

  /** 使い回し（reuseParts）をするか。断面・輪切りの表示中は、地面に切り口の材料が付いているので作り直す */
  private reusing() {
    return focusOn('reuseParts') && !this.cut;
  }
  /** 今 groups.landscape に入っている外構の元（reuseParts） */
  private landKept: { key: string; townKey?: string; site: SiteInfo; plan: LandscapePlan } | null = null;
  /** 今 groups.furniture に入っている家具の元（reuseParts） */
  private furKept: { key: string; fur: Pick<ReturnType<typeof buildFurniture>, 'potRoom' | 'items' | 'lights' | 'occupancy'> } | null = null;

  /** 外構だけを作り直す（3D 画面で植栽・フェンス・車などを置いたとき。建物・屋根・家具はそのまま） */
  rebuildLandscape(model: BuildingModel) {
    if (!this.state) return;
    // 敷地の高低差が変わると、玄関の土間・段（建物の側で作る）の高さも変わる
    if (JSON.stringify(stepSolidsOf(model)) !== JSON.stringify(this.state.meta.steps ?? [])) return this.setModel(model);
    const old = this.reusing() ? takeParts(this.groups.landscape) : (clearGroup(this.groups.landscape), []);
    const resolve = (k: string) => this.registry.get(k);
    const land = this.addLandscape(model, this.state.meta, exteriorFor(this.design), resolve, old);
    this.state = { ...this.state, model, site: land.site, plan: land.plan };
    this.walkOcc = null;
    this.roomOcc = null;
    this.dirty = true;
  }

  /** 家具を組み立てる前に、間接照明と窓の納まりを工務店の仕様に合わせる */
  private setFurnitureSpec() {
    const spec = resolveSpec(this.design.specId, this.design.specPatch);
    setFurnitureLighting({ indirect: spec.indirectLighting, spec });
  }

  /** 家具だけを作り直す（3D 画面で家具を置き直したとき。建物・屋根・外構はそのまま） */
  rebuildFurniture(model: BuildingModel) {
    if (!this.state) return;
    clearGroup(this.groups.furniture);
    this.furKept = null;
    const resolve = (k: string) => this.registry.get(k);
    setKitchenFinish(kitchenFinishOf(interiorFor(this.design).furniture.cabinet.color));
    setFurnitureVocab(interiorFor(this.design));
    this.setFurnitureSpec();
    const fur = buildFurniture(model);
    // 鉢を置く部屋は覚え直す。アクセントの壁は建物の形の側なので、次に建物を作り直すとき（setModel）に、テレビの位置へ合わせる
    this.furPlan = { potRoom: fur.potRoom, accentHints: this.furPlan?.accentHints ?? [] };
    this.groups.furniture.add(fur.mb.build(resolve, { name: 'furniture' }));
    this.groups.furniture.add(contactShadows(fur.occupancy, undefined, focusOn('cleanShade') ? floorHeights(model) : undefined));
    const gen = ++this.modelGen;
    this.loads.track(
      placeModels(fur.models, this.groups.furniture, () => gen === this.modelGen).then((n) => {
        if (n) {
          this.light.refresh();
          this.dirty = true;
        }
      }),
    );
    this.state = { ...this.state, model, lights: fur.lights, occupancy: fur.occupancy };
    this.walkOcc = null;
    this.roomOcc = null;
    this.updateInteriorLights();
    this.cutBuilt = null;
    if (this.cut) this.setCut(this.cut);
    this.dirty = true;
  }

  /**
   * 建物（壁・床・屋根）だけの当たり判定（歩行の壁抜け防止・床の高さ・回転の中心に使う）。
   * 開き戸・引戸の板は入れない: 戸は閉じて描くので、板を入れると戸口を通れなくなる（歩くモードでは近づくと戸が開く → autoDoors）
   */
  private occluder() {
    if (!this.state) return null;
    // 輪切り模型・断面を見ているときは、見えている模型の形（切った壁・床・下屋）で当てる。
    // 隠してある元の建物（上の階・屋根）で当てると、見えない屋根の手前でズームが止まり、見えない壁が回転の軸になる
    const cutShown = !!this.cut && !!this.cutBuilt;
    const cutKey = JSON.stringify(this.cut) + (cutShown ? '|' + this.cutBuilt!.key : '');
    if (!this.walkOcc || this.walkOcc.state !== this.state || this.walkOcc.cut !== cutKey) {
      const solid = (m: THREE.Object3D): boolean => {
        for (let o: THREE.Object3D | null = m; o && o !== this.groups.cut; o = o.parent) if (o.name === 'cut-building' || o.name === 'cut-roof' || o.name.startsWith('cutdoor:')) return true;
        return false;
      };
      const baked = cutShown ? bakeWorldTriangles([{ root: this.groups.cut, kind: 'building' }], (m) => solid(m), { ancestors: false }) : null;
      this.walkOcc = { state: this.state, cut: cutKey, occ: baked && baked.triangles > 0 ? occluderFromTriangles(baked) : buildOccluder(this, { buildingOnly: true, doors: false }) };
    }
    return this.walkOcc.occ;
  }

  /**
   * 室内に立っているとき（回転表示）の当たり判定: 壁・床に加えて、窓のガラスも止まる面に入れる。
   * 室内から寄る・引く・ずらすときに、ガラスを抜けて庭へ出ない（外へ出るのは、外観の構図か歩くモードで）。
   * 戸の板は入れない（歩くモードと同じ。戸口を通ってとなりの部屋へ行ける）
   */
  private roomOcc: { state: SceneState; occ: ReturnType<typeof buildOccluder> } | null = null;
  private roomOccluder() {
    if (!this.state) return null;
    if (!this.roomOcc || this.roomOcc.state !== this.state) this.roomOcc = { state: this.state, occ: buildOccluder(this, { buildingOnly: true, doors: false, opaqueGlass: true }) };
    return this.roomOcc.occ;
  }

  /** 画面上の点（クライアント座標）の下にある面までの距離。無ければ地面との交点、それも無ければ null */
  private depthAt(cx: number, cy: number): number | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const nx = ((cx - r.left) / Math.max(1, r.width)) * 2 - 1;
    const ny = 1 - ((cy - r.top) / Math.max(1, r.height)) * 2;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    const occ = this.occluder();
    // 戸の板は当たり判定に入っていないので、別に当てる（閉じた戸を指してズームしたとき、戸の向こうの壁までの距離にならないように）
    const leaf = this.doors.length
      ? rc.intersectObjects(this.doors.filter((d) => d.group.userData.walkThrough).map((d) => d.group), true).find((x) => (x.object as THREE.Mesh).visible && x.distance > 0.05)
      : undefined;
    if (occ) {
      const hit = occ.bvh.raycastFirst(rc.ray, THREE.DoubleSide);
      if (hit && hit.distance > 0.05) return leaf ? Math.min(hit.distance, leaf.distance) : hit.distance;
    }
    if (leaf) return leaf.distance;
    // 家具・外構
    const hits = rc.intersectObjects([this.groups.furniture, this.groups.landscape], true);
    const h = hits.find((x) => (x.object as THREE.Mesh).visible && x.distance > 0.05);
    if (h) return h.distance;
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = new THREE.Vector3();
    if (rc.ray.intersectPlane(ground, p)) return p.distanceTo(this.camera.position);
    return null;
  }

  /** その位置の地面の高さ（傾斜地は地形、平らな敷地は 0） */
  private groundYAt(x: number, z: number): number {
    return this.state?.site.groundAt?.(x, z) ?? 0;
  }

  /** その位置の真下にある面（屋根・バルコニー・床。無ければ地面）の高さ */
  private surfaceBelow(pos: THREE.Vector3): number {
    const ground = this.groundYAt(pos.x, pos.z);
    const hit = this.occluder()?.bvh.raycastFirst(new THREE.Ray(pos.clone().setY(pos.y + 0.05), new THREE.Vector3(0, -1, 0)), THREE.DoubleSide);
    return hit ? Math.max(ground, hit.point.y) : ground;
  }

  /** 周辺の街並みまで見る画面か（null = 周辺環境（日照の周辺の建物・地形）を表示しているとき。体験リンクは false に固定する） */
  wideOrbit: boolean | null = null;
  private scopeCache: { state: SceneState; wide: boolean; cut: string; scope: OrbitScope } | null = null;
  private wideSeen = { at: -1e9, shown: false };
  /** 周辺環境に、表示中の物（周辺の建物・地形・実写 3D）があるか。0.5 秒に 1 回だけ調べる */
  private contextShown(): boolean {
    const now = performance.now();
    if (now - this.wideSeen.at > 500) {
      const walk = (o: THREE.Object3D): boolean => o.visible && ((o as THREE.Mesh).isMesh || o.children.some(walk));
      this.wideSeen = { at: now, shown: walk(this.groups.context) };
    }
    return this.wideSeen.shown;
  }
  /** 動かし方の決まりの物差し（家の箱・敷地・引ける限界） */
  private orbitScope(): OrbitScope | null {
    const st = this.state;
    if (!st) return null;
    const wide = this.wideOrbit ?? this.contextShown();
    const cut = JSON.stringify(this.cut);
    if (!this.scopeCache || this.scopeCache.state !== st || this.scopeCache.wide !== wide || this.scopeCache.cut !== cut) {
      // 輪切り模型を見ているときの「家」は、切り口までの模型（その上の空間は、模型をのぞき込むカメラの居場所）
      const box = st.meta.bbox.clone();
      const f = this.cut && 'level' in this.cut ? st.model.floors.find((x) => x.level === (this.cut as { level: number }).level) : undefined;
      if (f) box.max.y = Math.min(box.max.y, Math.max(box.min.y + 0.5, f.elevation * MM + CUT_HEIGHT + ORBIT_RULES.modelClear));
      this.scopeCache = { state: st, wide, cut, scope: scopeFor(box, { min: st.site.min, max: st.site.max }, wide) };
    }
    return this.scopeCache.scope;
  }

  /**
   * 室内（部屋の中）に立っているか。輪切り模型・断面を見ているときは外から見ている扱い。
   * 吹き抜けの上の空間も室内（下の部屋から見上げて寄っていくと、ここに入る）。
   * 車庫・ポーチ・バルコニーは、屋根・上の階の下にあれば室内（建物に組み込んだ車庫など。壁に囲まれていて、外の決まりで動くと壁の中・屋根裏へ抜ける）
   */
  private standingInside(p: THREE.Vector3 = this.camera.position): boolean {
    if (this.cut) return false;
    const t = this.roomAtCamera(true, p)?.ri.room.type;
    if (!t) return false;
    if (!['balcony', 'porch', 'carport', 'parking', 'deck', 'terrace'].includes(t)) return true;
    const up = this.occluder()?.bvh.raycastFirst(new THREE.Ray(p.clone(), new THREE.Vector3(0, 1, 0)), THREE.DoubleSide);
    return !!up && up.distance < 8;
  }

  /** a から b へ動くと、建物の面（壁・床・屋根）を突き抜ける・面のすぐ手前まで入るか */
  private moveBlocked(a: THREE.Vector3, b: THREE.Vector3): boolean {
    const occ = this.standingInside() ? this.roomOccluder() : this.occluder();
    if (!occ) return false;
    const d = b.clone().sub(a);
    const len = d.length();
    if (len < 1e-6) return false;
    const hit = occ.bvh.raycastFirst(new THREE.Ray(a.clone(), d.divideScalar(len)), THREE.DoubleSide);
    if (hit && hit.distance < len + 0.2) return true;
    // 面に沿って少しずつ寄って、壁・軒の中へ入り込まない: 動いた先が面のすぐそば（0.25m 以内）で、動く前より面に近づくなら止める
    // （進む向きへの視線だけでは、面とほぼ平行に動くときに当たらない）
    const gap = (p: THREE.Vector3) => {
      let min = 0.25;
      const ray = new THREE.Ray(p, new THREE.Vector3());
      for (let i = 0; i < 10; i++) {
        if (i < 8) ray.direction.set(Math.cos((i * Math.PI) / 4), 0, Math.sin((i * Math.PI) / 4));
        else ray.direction.set(0, i === 8 ? 1 : -1, 0);
        const h = occ.bvh.raycastFirst(ray, THREE.DoubleSide);
        if (h && h.distance < min) min = h.distance;
      }
      return min;
    };
    const gb = gap(b);
    return gb < 0.25 && gb < gap(a) - 1e-3;
  }

  /**
   * その視点で、家（輪切り模型のときは模型）か敷地の地面が、画面のまん中あたりにどのくらい写っているか（5×5 の格子に並べた視線のうち、当たった割合）。
   * 家の箱の中・すぐそば（中庭・屋根の上・模型の上）で、空や遠くの街並みだけを見ている向きを見分ける。
   * houseOnly = 敷地の地面は数えない（外から寄るとき。芝・舗装だけの絵にしない）
   */
  private seesHouse(pos: THREE.Vector3, quat: THREE.Quaternion, spread: number = ORBIT_RULES.sightSpread, houseOnly = false): number {
    const sc = this.orbitScope();
    const occ = this.occluder();
    if (!sc || sc.wide || !occ) return 1;
    // 輪切り模型は模型だけを数える（庭・舗装は数えない。寄りきって、模型の角と舗装だけの絵にしない）
    if (this.cut) houseOnly = true;
    const t = Math.tan((this.camera.fov * Math.PI) / 360) * spread;
    const ta = t * this.camera.aspect;
    const ray = new THREE.Ray(pos.clone(), new THREE.Vector3());
    const N = 5;
    let n = 0;
    for (let i = 0; i < N * N; i++) {
      ray.direction.set((((i % N) * 2) / (N - 1) - 1) * ta, ((Math.floor(i / N) * 2) / (N - 1) - 1) * t, -1).normalize().applyQuaternion(quat);
      // 表から見える面だけを数える（描かれるのは面の表だけ。壁・軒のすぐそばや中にいると、裏から当たる面は絵に写っていない）
      if (occ.bvh.raycastFirst(ray, THREE.FrontSide)) n++;
      else if (!houseOnly && ray.direction.y < -1e-3) {
        // 敷地の地面（庭・駐車場）
        const k = (sc.focus.min.y - pos.y) / ray.direction.y;
        const x = pos.x + ray.direction.x * k;
        const z = pos.z + ray.direction.z * k;
        if (k > 0 && x >= sc.focus.min.x && x <= sc.focus.max.x && z >= sc.focus.min.z && z <= sc.focus.max.z) n++;
      }
    }
    return n / (N * N);
  }

  /**
   * 画面のまん中あたり（spread）の視線のうち、庭木の樹冠に先に当たる割合（5×5 の視線。家の形・地面より手前で当たるもの）。
   * 寄るときに、木だけの絵にしない（orbitRules.ts の OrbitEnv.hidden）
   */
  private crownShare(pos: THREE.Vector3, quat: THREE.Quaternion, spread: number): number {
    const crowns = this.crowns();
    if (!crowns.length) return 0;
    const occ = this.occluder();
    const t = Math.tan((this.camera.fov * Math.PI) / 360) * spread;
    const ta = t * this.camera.aspect;
    const ray = new THREE.Ray(pos.clone(), new THREE.Vector3());
    const N = 5;
    let n = 0;
    for (let i = 0; i < N * N; i++) {
      ray.direction.set((((i % N) * 2) / (N - 1) - 1) * ta, ((Math.floor(i / N) * 2) / (N - 1) - 1) * t, -1).normalize().applyQuaternion(quat);
      const hit = occ?.bvh.raycastFirst(ray, THREE.FrontSide);
      if (behindCrown(ray, crowns, hit ? hit.distance : Infinity)) n++;
    }
    return n / (N * N);
  }

  /** 庭木の樹冠を包む箱（orbitRules.ts の crownBox）。図面ごとに 1 回だけ作る */
  private crownCache: { state: SceneState; boxes: THREE.Box3[] } | null = null;
  private crowns(): THREE.Box3[] {
    const st = this.state;
    if (!st) return [];
    if (this.crownCache?.state !== st) this.crownCache = { state: st, boxes: (st.plan?.trees ?? []).map((t) => crownBox(t, this.groundYAt(t.x, t.z))) };
    return this.crownCache.boxes;
  }

  /** 画面上の点の下にある物の位置（家・家具・外構・地面。周辺まで見る画面では周辺の建物・地形も）。空なら null */
  private pointAt(cx: number, cy: number): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((cx - r.left) / Math.max(1, r.width)) * 2 - 1, 1 - ((cy - r.top) / Math.max(1, r.height)) * 2), this.camera);
    let d = this.depthAt(cx, cy);
    if (this.contextShown()) {
      const h = rc.intersectObject(this.groups.context, true).find((x) => (x.object as THREE.Mesh).visible && x.distance > 0.05);
      if (h && (d == null || h.distance < d)) d = h.distance;
    }
    return d == null ? null : rc.ray.at(d, new THREE.Vector3());
  }

  /** 回し始め: 押した所から軸を決める。視線の先の点（OrbitControls の中心）は軸と同じ奥行きに置く（回す・ずらす速さの基準。視線は変えない） */
  private beginOrbit(cx: number, cy: number) {
    // 家が画面に無く、押した所にも何も無い（迷子）ときは軸を決めない。そのまま動かし始めたら、全体が見える所へ戻す（毎コマの takeRescue）
    this.guide.beginRotate(this.pointAt(cx, cy));
    const p = this.guide.pivot;
    if (!p) return;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const dist = Math.max(0.3, Math.min(400, p.clone().sub(this.camera.position).dot(dir)));
    this.controls.target.copy(this.camera.position).addScaledVector(dir, dist);
    this.guide.sync();
    this.controls.update();
  }

  /** 外観の 2 点透視のシフトを解く。見えている絵のまん中が動かないように、シフトの分だけ視線を上下に向け直す */
  private dropShift() {
    const cam = this.camera;
    if (!cam.shiftY) return;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const d = Math.max(1, cam.position.distanceTo(this.controls.target));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    this.controls.target.copy(cam.position).addScaledVector(dir, d).addScaledVector(up, cam.shiftY * Math.tan((cam.fov * Math.PI) / 360) * d);
    cam.shiftY = 0;
    cam.updateProjectionMatrix();
    cam.lookAt(this.controls.target);
    this.guide.sync();
  }

  /** 全体を見る: 家の全体が入る所まで、今見ている側のまま引く（迷ったときにひと押しで戻れる） */
  viewAll() {
    const st = this.state;
    const sc = this.orbitScope();
    if (!st || !sc) return;
    if (this.navMode === 'walk') this.setNavMode('orbit');
    const aspect = Math.max(0.2, this.container.clientWidth / Math.max(1, this.container.clientHeight));
    const inside = sc.house.containsPoint(this.camera.position);
    const road = st.site.roadDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 5);
    const v = fitView(sc.house, 45, aspect, inside ? null : this.camera.position, road, this.cut ? 48 : 28);
    this.flyTo({ pos: v.pos, target: v.target, fov: 45 });
  }

  /** ダブルクリックした点を、画面のまん中（次に回すときの軸）にする。室内・歩いているとき・物を置いているときは何もしない */
  private centerAt(cx: number, cy: number) {
    if (this.navMode === 'walk' || this.onPick || this.drag || this.standingInside()) return;
    const hit = this.pointAt(cx, cy);
    const sc = this.orbitScope();
    if (!hit || !sc || sc.focus.distanceToPoint(hit) > sc.pivotReach) return;
    if (this.camera.shiftY) this.dropShift();
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const v = centerOn(this.camera.position, dir, hit, this.groundYAt(hit.x, hit.z) + ORBIT_RULES.groundClearance);
    this.flyTo({ pos: v.pos, target: v.target, fov: this.camera.fov }, 450);
  }

  /**
   * ホイールのズーム: カーソルの下の面までの距離に比例した一歩で、カーソルの方向へ進む／下がる。
   * 面の手前でいったん止まり、外から見ているときは、さらに寄ると壁・窓の向こうの部屋へ抜ける（面の中では止まらない）。
   * 室内・輪切り模型では壁・床を抜けない（orbitRules.ts の wheelMove）
   */
  private wheelZoom(e: WheelEvent) {
    const notch = Math.max(-4, Math.min(4, e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? e.deltaY : e.deltaY / 100));
    this.zoomAt(e.clientX, e.clientY, notch);
  }

  private zoomAt(cx: number, cy: number, notch: number) {
    if (!notch) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const nx = ((cx - r.left) / Math.max(1, r.width)) * 2 - 1;
    const ny = 1 - ((cy - r.top) / Math.max(1, r.height)) * 2;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    const inside = this.standingInside();
    const occ = inside ? this.roomOccluder() : this.occluder();
    let raw = this.depthAt(cx, cy);
    if (inside && occ) {
      // 室内: ガラスの向こうの遠い物ではなく、ガラスまでの距離で一歩を決める（ガラスの手前で止まる）
      const g = occ.bvh.raycastFirst(rc.ray, THREE.DoubleSide);
      if (g && g.distance > 0.05 && (raw == null || g.distance < raw)) raw = g.distance;
      // 家具も止まる面（壁までの距離で進むと、手前のソファ・植木の中で止まる）
      const f = rc.intersectObject(this.groups.furniture, true).find((x) => (x.object as THREE.Mesh).visible && x.distance > 0.05);
      if (f && (raw == null || f.distance < raw)) raw = f.distance;
    }
    const sc = this.orbitScope();
    let aimedHome = false;
    if (sc && !inside) {
      // 空・遠くの地面・遠くの街並みを指しているときは、家のまん中へ向かって寄る／そこから引く
      // （空へ向かって寄ると、屋根を越えて家が画面から消える）
      const aim = zoomAim(raw == null ? null : rc.ray.at(raw, new THREE.Vector3()), sc);
      let toHome = aim.home;
      if (!toHome && sc.wide && !this.cut) {
        // 周辺まで見る画面（日照）: カーソルの方へ進むと建物が画面のまん中から外れていくときは、建物のまん中へ向かって寄る／そこから引く
        // （止まったきりにしない。まわりの家へ寄りきって、建物が端に細く残るだけの絵にもしない）
        const d0 = this.zoomRemain.dot(rc.ray.direction);
        const len = wheelMove(notch, { depth: raw == null ? null : Math.max(0, raw - d0), blocked: false, passTo: null, backRoom: null, zoomSpeed: this.controls.zoomSpeed, clear: zoomClear(false) });
        if (len && this.guide.limitMove(this.zoomRemain.clone().addScaledVector(rc.ray.direction, len)) < 0.98) toHome = true;
      }
      const to = (toHome ? sc.house.getCenter(new THREE.Vector3()) : aim.point).sub(this.camera.position);
      const far = to.length();
      if (toHome && far > 0.5) {
        rc.ray.direction.copy(to.divideScalar(far));
        const hit = occ?.bvh.raycastFirst(new THREE.Ray(this.camera.position.clone(), rc.ray.direction.clone()), THREE.DoubleSide);
        raw = hit && hit.distance > 0.05 ? hit.distance : far;
        aimedHome = true;
      }
    }
    const dir = rc.ray.direction;
    // まだ消化していない前回までのホイールの分は、進んだものとして数える（続けて回しても面の手前で止まる）
    const pending = this.zoomRemain.dot(dir);
    const depth = raw == null ? null : Math.max(0, raw - pending);
    let passTo: number | null = null;
    let backRoom: number | null = null;
    let landNudge: THREE.Vector3 | null = null;
    // 外から寄るときは、壁・屋根の 1.5m 手前でいったん止まる（塗りだけ・板だけの絵にしない）。室内・模型は 0.35m 手前まで。
    // 外からは、さらに 1 枚の面が画面のほとんどになる手前まで（目の高さで壁へまっすぐ寄ったときに、壁の塗りだけの絵にしない。faceClear）
    let clear = zoomClear(inside || !!this.cut);
    if (notch < 0 && !inside && !this.cut && depth != null) {
      const from = this.camera.position.clone().add(this.zoomRemain);
      const at = new THREE.Vector3();
      clear = faceClear(depth, clear, (d) => this.viewMix(at.copy(from).addScaledVector(dir, depth - d), this.camera.quaternion, THREE.FrontSide).face);
    }
    if (occ && notch < 0 && !inside && !aimedHome && !this.cut && depth != null && depth - clear <= 0.1 && Math.abs(dir.y) < 0.5) {
      // 壁・窓の向こうへ: 壁の厚み・サッシを越えた先の、部屋の中に降りる（屋根・床は抜けない）
      const gaps: number[] = [];
      const o = rc.ray.at(raw! + 0.02, new THREE.Vector3());
      for (let i = 0; i < 4; i++) {
        const hit = occ.bvh.raycastFirst(new THREE.Ray(o.clone(), dir), THREE.DoubleSide);
        if (!hit) break;
        gaps.push(hit.distance + 0.02);
        o.copy(hit.point).addScaledVector(dir, 0.02);
      }
      // 物入れのような狭い所には降りない（その先の部屋へ）
      const land = passLanding(gaps, ORBIT_RULES.surfaceClear, ORBIT_RULES.landingRoom);
      // 降りる先は部屋の中だけ（壁の中の隙間・屋根裏・床下には降りない）。物入れ・トイレのような狭い部屋にも降りない（壁しか見えない）
      const at = land == null ? null : this.camera.position.clone().addScaledVector(dir, depth + land);
      const room = land != null && at && this.standingInside(at) ? this.roomAtCamera(true, at) : null;
      if (at && room && canLand(room.ri.room.area)) {
        passTo = depth + land!;
        // 壁際・隅には降りない: 降りた所から前後・左右の壁までを測り、壁から離れた所（狭ければ壁と壁のまん中）へ寄せる
        const fwd = new THREE.Vector3(dir.x, 0, dir.z);
        if (fwd.lengthSq() > 1e-6) {
          fwd.normalize();
          const side = new THREE.Vector3(-fwd.z, 0, fwd.x);
          const gap = (v: THREE.Vector3) => occ.bvh.raycastFirst(new THREE.Ray(at.clone(), v), THREE.DoubleSide)?.distance ?? null;
          const n = fwd.clone().multiplyScalar(awayFromWalls(gap(fwd), gap(fwd.clone().negate()))).addScaledVector(side, awayFromWalls(gap(side), gap(side.clone().negate())));
          // 寄せた先も同じ部屋の中のときだけ（壁を越えて隣の部屋・外へは寄せない）
          const to = at.clone().add(n);
          if (n.lengthSq() > 1e-6 && this.standingInside(to) && this.roomAtCamera(true, to)?.ri.room === room.ri.room && !occ.bvh.raycastFirst(new THREE.Ray(at.clone(), n.clone().normalize()), THREE.DoubleSide, 0, n.length() + 0.2)) landNudge = n;
        }
      }
    }
    if (occ && notch > 0 && inside) {
      const hit = occ.bvh.raycastFirst(new THREE.Ray(this.camera.position.clone(), dir.clone().negate()), THREE.DoubleSide);
      if (hit) backRoom = Math.max(0, hit.distance + pending);
    }
    const move = wheelMove(notch, { depth, blocked: inside || !!this.cut, passTo, backRoom, zoomSpeed: this.controls.zoomSpeed, clear });
    this.zoomPassing = passTo != null && move === passTo;
    const step = dir.clone().multiplyScalar(move);
    if (this.zoomPassing && landNudge) step.add(landNudge);
    // 引くときは、カメラの高さを下げない（見上げたまま引くと、地面まで沈んでいく）
    if (move < 0) step.y += backLift(step, this.camera.quaternion);
    this.zoomRemain.add(step);
    this.guide.engage();
    this.anim = null;
    this.lastMove = performance.now();
  }

  /** 壁の向こうの部屋へ抜けている途中（この間だけ、面を突き抜ける動きを止めない） */
  private zoomPassing = false;

  /** ズームの残りを消化する（約 0.12 秒で追いつく指数的な動き。コマ数が少なくても同じ時間で終わる） */
  private stepZoom(dt: number): boolean {
    if (this.zoomRemain.lengthSq() < 1e-8) return false;
    const part = this.zoomPassing ? 1 : 1 - Math.exp(-dt / 0.09);
    const mv = this.zoomRemain.clone().multiplyScalar(part);
    this.zoomRemain.sub(mv);
    if (this.zoomRemain.lengthSq() < 1e-6) {
      mv.add(this.zoomRemain);
      this.zoomRemain.set(0, 0, 0);
    }
    if (this.zoomPassing) this.zoomPassing = false;
    else {
      // 家が画面から出ていく・家が点になる・面を突き抜ける動きは、その手前で止める
      let s = this.moveBlocked(this.camera.position, this.camera.position.clone().add(mv)) ? 0 : this.guide.limitMove(mv);
      // 輪切り模型は上からのぞき込む物: 切り口より下（壁と壁の間）へは降りない
      const sc = this.cut && 'level' in this.cut ? this.orbitScope() : null;
      if (sc) s = Math.min(s, stayOutside(sc.house, this.camera.position, mv));
      // 外では、見下ろしたまま地面のすぐ上までは寄らない（舗装・芝だけの絵にしない）
      else if (!this.standingInside()) {
        const p = this.camera.position;
        s = Math.min(s, groundLookStop(p.y, mv.y, this.surfaceBelow(p.clone().add(mv)), -Math.asin(this.camera.getWorldDirection(new THREE.Vector3()).y)));
      }
      if (s < 1) {
        mv.multiplyScalar(s);
        this.zoomRemain.set(0, 0, 0);
        if (mv.lengthSq() < 1e-10) return false;
      }
    }
    const home = this.orbitScope()?.house.getCenter(new THREE.Vector3()) ?? null;
    const far0 = home ? this.camera.position.distanceTo(home) : 0;
    this.camera.position.add(mv);
    this.controls.target.add(mv);
    // 引いた（家から遠ざかった）とき、家が画面のまん中から外れていたら、家のほうへ向け直す（引ききって、まわりの街並みだけの絵にしない）。
    // 空・遠くを指して引くときは、視線の向きではなく家のまん中から離れる向きへ下がるので、「遠ざかったか」で見る
    // （寄る動き = 視線の向きへ進む動きでは向け直さない。庭の端へ寄っていくときに、家のほうへ振り向かない）
    if (home && !this.standingInside() && this.camera.position.distanceTo(home) > far0 + 1e-6 && mv.dot(this.camera.getWorldDirection(new THREE.Vector3())) < 0.3 * mv.length()) this.guide.steerHome(mv.length());
    // 回転の中心が真後ろ・すぐ足元にならないように、視線の先 1.5m 以上に置き直す
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const ahead = this.controls.target.clone().sub(this.camera.position).dot(dir);
    if (ahead < 1.5) this.controls.target.copy(this.camera.position).addScaledVector(dir, 1.5);
    this.clampAboveFloor();
    this.camMoved();
    return true;
  }

  /** カメラが床・地面より下に潜らないようにする。潜った分は回転の中心ごと持ち上げる（＝見上げに変わる） */
  private clampAboveFloor() {
    if (this.navMode === 'walk') return;
    const pos = this.camera.position;
    let floor = this.groundYAt(pos.x, pos.z);
    const occ = this.occluder();
    if (occ) {
      // 少し上から下へ: 1 コマで床をわずかに突き抜けた場合も、その床を拾う
      const ray = new THREE.Ray(pos.clone().setY(pos.y + 0.3), new THREE.Vector3(0, -1, 0));
      const hit = occ.bvh.raycastFirst(ray, THREE.DoubleSide);
      if (hit && hit.distance < 6) floor = hit.point.y;
    }
    const minY = floor + 0.25;
    if (pos.y >= minY) return;
    const dy = minY - pos.y;
    pos.y += dy;
    this.controls.target.y += dy;
    this.camera.lookAt(this.controls.target);
  }

  /** 水平な前方向 */
  private forwardFlat() {
    const f = new THREE.Vector3();
    this.camera.getWorldDirection(f);
    f.y = 0;
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    return f.normalize();
  }

  /** 目線モードの見回し（yaw: 左右、pitch: 上下、ラジアン） */
  private lookBy(yaw: number, pitch: number, lim: { up: number; down: number } = { up: Math.PI * 0.42, down: Math.PI * 0.42 }) {
    const turned = (y: number, p: number) => {
      const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      e.y += y;
      e.x = lookPitch(e.x, p, lim);
      e.z = 0;
      return new THREE.Quaternion().setFromEuler(e);
    };
    let q = turned(yaw, pitch);
    // 屋根の下のバルコニー・ポーチで見回すときは、手すり壁だけ・壁だけ・空だけの向きへは回らない（orbitRules.ts の lookAllowed）。
    // 左右・上下のうち片方だけが当たるときは、もう片方だけ回る（限界に沿って滑る）
    if (this.lookHere && this.navMode !== 'walk' && this.onPorch()) {
      const pos = this.camera.position;
      const before = this.viewMix(pos, this.camera.quaternion);
      const ok = (y: number, p: number) => lookAllowed(before, this.viewMix(pos, turned(y, p)));
      if (!ok(yaw, pitch)) {
        const s = allowedFraction((k) => ok(yaw * k, pitch * k));
        if (s > 0.05) q = turned(yaw * s, pitch * s);
        else if (yaw && ok(yaw, 0)) q = turned(yaw, 0);
        else if (pitch && ok(0, pitch)) q = turned(0, pitch);
        else return;
      }
    }
    this.camera.quaternion.copy(q);
    this.syncWalkTarget();
    this.camMoved();
  }

  /** 屋根の下のバルコニー・ポーチ・デッキ・テラスに立っているか（その場の見回しで、手すり壁・空だけの向きへ回さない） */
  private onPorch(): boolean {
    const t = this.roomAtCamera(true)?.ri.room.type;
    return !!t && ['balcony', 'porch', 'deck', 'terrace'].includes(t) && this.standingInside();
  }

  /**
   * その視点の絵に、いちばん多く写っている 1 枚の面（同じ平面の壁・屋根・手すり壁。face）と空（sky）が占める割合（9×9 の視線）。
   * 外から寄るとき（faceClear。表から見える面だけ = FrontSide）と、バルコニー・ポーチの見回し（lookAllowed）に使う
   */
  private viewMix(pos: THREE.Vector3, quat: THREE.Quaternion, side: THREE.Side = THREE.DoubleSide): { face: number; sky: number } {
    const occ = this.occluder();
    if (!occ) return { face: 0, sky: 0 };
    const t = Math.tan((this.camera.fov * Math.PI) / 360);
    const ta = t * this.camera.aspect;
    const ray = new THREE.Ray(pos.clone(), new THREE.Vector3());
    const N = 9;
    const hits: { n: THREE.Vector3; p: THREE.Vector3 }[] = [];
    // 想定の街並みの家（見えている区画）も空ではない
    const town = this.town.filter((t) => t.g.visible && t.solid).map((t) => t.solid!);
    const tp = new THREE.Vector3();
    let sky = 0;
    for (let i = 0; i < N * N; i++) {
      ray.direction.set((((i % N) + 0.5) / N * 2 - 1) * ta, ((Math.floor(i / N) + 0.5) / N * 2 - 1) * t, -1).normalize().applyQuaternion(quat);
      const hit = occ.bvh.raycastFirst(ray, side);
      if (hit?.face) hits.push({ n: hit.face.normal.clone(), p: hit.point.clone() });
      else if (ray.direction.y >= 0 && !town.some((b) => ray.intersectBox(b, tp))) sky++;
    }
    return { face: largestPlaneShare(hits, N * N), sky: sky / (N * N) };
  }

  private syncWalkTarget() {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.controls.target.copy(this.camera.position).addScaledVector(dir, 3);
  }

  /** 今いる場所の床の高さ（カメラの真下 4m 以内に床があれば） */
  private floorBelow(): number | null {
    const occ = this.occluder();
    if (!occ) return 0;
    const ray = new THREE.Ray(this.camera.position.clone(), new THREE.Vector3(0, -1, 0));
    const hit = occ.bvh.raycastFirst(ray, THREE.DoubleSide);
    if (hit && hit.distance < 4) return hit.point.y;
    return this.camera.position.y < 4 ? 0 : null;
  }

  /**
   * 玄関の正面で、玄関の戸までまっすぐ歩ける立ち位置（目の高さ）。なるべく遠く（want m）から。
   * 玄関が建物の奥まった所にある家（ポーチの袖壁・目隠し壁の内側）では、壁の手前から歩くと壁で止まってしまうので、
   * 目とひざの高さで戸まで見通せる距離まで近づける
   */
  private entranceApproach(want: number): THREE.Vector3 {
    const ent = this.state!.meta.entrance!;
    const occ = this.occluder();
    const ray = new THREE.Ray();
    const at = (d: number) => new THREE.Vector3(ent.pos.x + ent.outward.x * d, this.eyeHeight, ent.pos.z + ent.outward.z * d);
    for (const d of [want, want * 0.75, want * 0.55, 2.4, 1.8, 1.3]) {
      if (d > want) continue;
      const p = at(d);
      if (!occ) return p;
      let clear = true;
      for (const dy of [0, -0.9]) {
        ray.origin.copy(p).setY(p.y + dy);
        ray.direction.set(-ent.outward.x, 0, -ent.outward.z).normalize();
        const hit = occ.bvh.raycastFirst(ray, THREE.DoubleSide);
        // 戸の板は当たり判定に入っていない。戸の少し先（0.5m）までに壁があれば、まっすぐ歩けない
        if (hit && hit.distance < d + 0.5) clear = false;
      }
      if (clear) return p;
    }
    return at(1.3);
  }

  /**
   * 目線モード: クリックした床の場所まで歩く（視線の向きはそのまま）。床に当たらなければ false。
   * 家具の上・壁・遠すぎる所（15m 超）・階が違う高さは動かない。壁ぎわは 0.4m 手前で止まる
   */
  private walkToClick(ndc: THREE.Vector2): boolean {
    const occ = this.occluder();
    if (!occ) return false;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const hit = occ.bvh.raycastFirst(rc.ray, THREE.DoubleSide);
    let point: THREE.Vector3 | null = null;
    if (hit && hit.face) {
      if (Math.abs(hit.face.normal.y) < 0.7) return false;
      point = hit.point.clone();
    } else {
      // 屋外の地面
      const p = new THREE.Vector3();
      if (rc.ray.direction.y < -0.02 && rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) point = p;
    }
    if (!point) return false;
    const eye = this.camera.position.clone().sub(this.bob);
    const dist = Math.hypot(point.x - eye.x, point.z - eye.z);
    if (dist < 0.4 || dist > 15) return false;
    // 床は足もとより下にある面だけ（天井・見上げた面は除く）。階段の数段ぶん（1.6m）までは上り下りできる
    const footY = eye.y - this.eyeHeight;
    if (point.y > eye.y - 0.3 || Math.abs(point.y - footY) > 1.6) return false;
    // 手前に家具があれば、その家具を指している（床ではない）
    const fur = rc.intersectObjects([this.groups.furniture], true).find((x) => (x.object as THREE.Mesh).visible && x.distance > 0.05);
    const toPoint = point.distanceTo(this.camera.position);
    if (fur && fur.distance < toPoint - 0.05) return false;
    const pos = new THREE.Vector3(point.x, point.y + this.eyeHeight, point.z);
    // 壁ぎわは手前で止まる
    const dir = new THREE.Vector3(point.x - eye.x, 0, point.z - eye.z).normalize();
    const wall = occ.bvh.raycastFirst(new THREE.Ray(pos.clone(), dir), THREE.DoubleSide);
    if (wall && wall.distance < 0.4) pos.addScaledVector(dir, -(0.4 - wall.distance));
    const look = new THREE.Vector3();
    this.camera.getWorldDirection(look);
    this.clearBob();
    this.walkVel.set(0, 0, 0);
    this.walkImpulse.set(0, 0, 0);
    this.bodyYaw = null;
    this.fovTo = null;
    this.flyTo({ pos, target: pos.clone().addScaledVector(look, 3), fov: this.walkWide ? Viewer.WALK_FOV_WIDE : Viewer.WALK_FOV }, Math.max(450, Math.min(2600, (dist / 2.2) * 1000)));
    return true;
  }

  /** 玄関を入った所（戸の内側 1m）に立ち、家の奥を向いて歩き始める。玄関が読めていない家は false（呼び出し側で別の始め方をする） */
  walkFromEntrance(): boolean {
    const ent = this.state?.meta.entrance;
    if (!ent) return false;
    const pos = this.camera.position;
    pos.set(ent.pos.x - ent.outward.x * 1.0, ent.pos.y + this.eyeHeight, ent.pos.z - ent.outward.z * 1.0);
    // 正面（家の奥）が 2.5m 以上あいていれば正面、壁が近ければ、いちばん奥まで見通せる向き（戸のほうへは向かない）
    const inward = new THREE.Vector3(-ent.outward.x, 0, -ent.outward.z).normalize();
    const occ = this.occluder();
    let dir = inward;
    if (occ) {
      const reach = (d: THREE.Vector3) => occ.bvh.raycastFirst(new THREE.Ray(pos.clone(), d), THREE.DoubleSide)?.distance ?? 30;
      if (reach(inward) < 2.5) {
        let best = reach(inward);
        for (let k = 1; k < 16; k++) {
          const d = inward.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (k * Math.PI) / 8);
          if (d.dot(inward) < -0.5) continue;
          const r = Math.min(12, reach(d));
          if (r > best + 0.3) {
            best = r;
            dir = d;
          }
        }
      }
    }
    this.camera.lookAt(pos.clone().addScaledVector(dir, 3));
    this.clearBob(false);
    this.setNavMode('walk');
    return true;
  }

  /** 屋外（玄関の正面・アプローチ側）に立って、目線モードで歩き始める。そのまま進むと玄関の戸が開いて中へ入れる */
  walkFromOutside() {
    const st = this.state;
    if (st) {
      const ent = st.meta.entrance;
      const b = st.meta.bbox;
      const pos = this.camera.position;
      if (ent) {
        pos.copy(this.entranceApproach(6));
        this.camera.lookAt(new THREE.Vector3(ent.pos.x, pos.y, ent.pos.z));
      } else {
        const c = b.getCenter(new THREE.Vector3());
        const dir = pos.clone().setY(0).sub(c.clone().setY(0));
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize();
        pos.set(c.x + dir.x * ((b.max.x - b.min.x) / 2 + 6), this.eyeHeight, c.z + dir.z * ((b.max.z - b.min.z) / 2 + 6));
        this.camera.lookAt(c.setY(this.eyeHeight));
      }
    }
    this.setNavMode('walk');
  }

  /** 目線の高さに降りる（上空から切り替えたときは建物の前に立つ） */
  private enterEyeLevel() {
    const b = this.state?.meta.bbox;
    const pos = this.camera.position;
    if (b && pos.y > 6) {
      // 上空からは、玄関があれば玄関の正面、無ければ今いる方角の建物の外に立つ
      const ent = this.state!.meta.entrance;
      if (ent) pos.copy(this.entranceApproach(4));
      else {
        const c = new THREE.Vector3((b.min.x + b.max.x) / 2, 0, (b.min.z + b.max.z) / 2);
        const dir = pos.clone().setY(0).sub(c);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize();
        const rx = (b.max.x - b.min.x) / 2 + 4;
        const rz = (b.max.z - b.min.z) / 2 + 4;
        pos.copy(c).add(new THREE.Vector3(dir.x * rx, 0, dir.z * rz));
      }
      pos.y = this.eyeHeight;
      const look = b.getCenter(new THREE.Vector3()).setY(this.eyeHeight);
      this.camera.lookAt(look);
    } else {
      const fy = this.floorBelow();
      pos.y = (fy ?? 0) + this.eyeHeight;
      // 水平に近い視線に戻す
      const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      e.x = Math.max(-0.35, Math.min(0.35, e.x));
      e.z = 0;
      this.camera.quaternion.setFromEuler(e);
    }
    this.walkVel.set(0, 0, 0);
    this.walkImpulse.set(0, 0, 0);
    this.syncWalkTarget();
    this.camMoved();
  }

  /** GPU のリセットからの復帰を待つ */
  async waitForContext(timeoutMs = 15000): Promise<boolean> {
    const t0 = performance.now();
    while (this.contextLost && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 100));
    return !this.contextLost;
  }

  resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    // 仕上げ表示の画素比は画面の大きさで決まる（描く画素の上限）ので、大きさが変わったら決め直す
    const want = this.fullPR();
    if (Math.abs(this.renderer.getPixelRatio() - want) > 0.01) this.renderer.setPixelRatio(want);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.motionPR = false;
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.dirty = true;
  }

  invalidate() {
    this.dirty = true;
  }

  private paused = false;
  pause(p: boolean) {
    this.paused = p;
    if (!p) this.dirty = true;
  }

  /** 毎コマ呼ぶ処理（Google 実写 3D のタイル選択など）。true を返すと描き直す */
  readonly frameHooks = new Set<() => boolean>();

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.paused) return;
    for (const hook of this.frameHooks) if (hook()) this._dirty = true;
    const now = performance.now();
    const dt = Math.min(0.25, (now - this.lastTick) / 1000);
    this.lastTick = now;
    if (this.anim) {
      const t = Math.min(1, (now - this.anim.t0) / this.anim.dur);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.applyView(lerpView(this.anim.from, this.anim.to, k));
      if (t >= 1) {
        this.anim = null;
        if (this.navMode === 'walk') this.autoDoors();
      }
      this.camMoved();
      if (this.navMode === 'walk') this.onWalkChange?.();
    }
    if (this.keys.size || this.walkVel.lengthSq() > 1e-6 || this.walkImpulse.lengthSq() > 1e-6 || this.bobAmp > 1e-3 || Math.abs(this.turnVel) > 1e-3) this.walk(dt);
    this.stepFov(dt);
    this.stepDoors(dt);
    if (this.easeRoomGain(dt)) this._dirty = true;
    if (this.drift && !this.anim && this.navMode !== 'walk') {
      // ゆっくり回り込む（高品質描画のまま: 操作扱いにしない）
      const t = this.controls.target;
      const p = this.camera.position.clone().sub(t).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.drift * dt).add(t);
      this.camera.position.copy(p);
      const look = t.clone();
      if (this.camera.shiftY !== 0) look.y = p.y;
      this.camera.lookAt(look);
      // カメラだけが動く: 影は描き直さない
      this._dirty = true;
    }
    if (this.navMode !== 'walk' && this.stepZoom(dt)) this.guide.sync();
    // 慣性はコマ数ではなく時間で減らす（重い環境でコマが少ないと、慣性がだらだら長く続いて「ズズズ」と滑っていた）。
    // 60fps で 1 コマ 20% 減衰 ＝ 約 0.2 秒で止まる（0.1 秒だと止まり方が急で雑に見えた）
    this.controls.dampingFactor = Math.min(0.9, 1 - Math.pow(0.8, Math.max(0.5, dt * 60)));
    // 回転の速さ: 室内（回転の中心が近い）はゆっくり、外観は速め。室内で少し動かしただけで大きく振れる「雑な」動きを抑える
    {
      const dist = this.camera.position.distanceTo(this.controls.target);
      this.controls.rotateSpeed = dist < 6 ? 0.42 : dist < 14 ? 0.6 : 0.8;
      this.controls.panSpeed = dist < 6 ? 0.7 : 1.1;
    }
    const moved = this.navMode === 'walk' ? false : this.controls.update();
    if (moved) {
      this.clampAboveFloor();
      this.guide.sync();
      this.camMoved();
    }
    // 迷子のまま動かし始めた・回しても動けないコマが続いた: 全体が見える所へ戻す
    if (this.guide.takeRescue()) this.viewAll();
    this.pivotMark.update(this.guide.rotating ? this.guide.pivot : null, this.camera);
    this.updateDimLabels();
    // 操作中（直近 0.2 秒以内にカメラが動いた）は後処理なし・低めの解像度で軽く描き、止まったら高品質で1枚描く
    // 操作中（直近 0.35 秒以内にカメラが動いた）は後処理なしで素早く描き、止まったら後処理込みで 1 枚描く。
    // 解像度は切り替えない（切り替えるたびに後処理のバッファを作り直してカクつくため）
    const moving = now - this.lastMove < 350;
    this.showDrawing(now, moving);
    if (this.still.active) {
      if (!moving && !this._dirty) {
        // 画素比は写す直前に戻す（先に戻すと、写すまでの間、画面が空になる）
        if (this.still.step(() => this.setMotionPR(false))) {
          this.stillRetry = 0;
          this.stillAt = performance.now();
          this.onAfterRender?.();
        }
        return;
      }
      this.still.cancel();
      this.stillRetry++;
      this._dirty = true;
    }
    if (moving) {
      // GPU の無い機械: 構図が跳んだだけ（操作でも移動の途中でもない）なら、操作中の軽い絵は挟まずに止まった絵を待つ。
      // 軽い絵は別のプログラムを使うので、組み立てが 2 組分になる
      if (this.softwareGL && !shaderGateOff() && !this.userMoving()) return;
      if (!this._dirty || !this.canDraw('screen')) return;
      this._dirty = false;
      // 操作中は描く画素を減らす（後処理のバッファには触らないので切り替えは軽い）
      this.motionFrameMs = this.motionFrameMs * 0.8 + dt * 1000 * 0.2;
      this.setMotionPR(true);
      this.flushShadow();
      this.renderer.render(this.scene, this.camera);
      this.onAfterRender?.();
      this.hqPending = true;
      return;
    }
    if (!this._dirty && !this.hqPending) {
      this.warmTimes(now);
      return;
    }
    if (!this.canDraw(this.quality === 'high' ? 'composer' : 'screen')) return;
    this._dirty = false;
    this.hqPending = false;
    // 日照の図の点・線は、太さを画面の画素比で決める。操作中の低い画素比のままでは分けて描かない
    if (this.quality === 'high' && this.softwareGL && !this.drift && !(this.groups.overlay.visible && this.motionPR) && this.stillRetry < 3 && !stillStepsOff()) {
      this.prepareFrame();
      this.still.begin();
      return;
    }
    this.setMotionPR(false);
    this.renderFrame();
    this.stillRetry = 0;
    this.stillAt = performance.now();
  };

  /** 描き直しを待っている間の知らせ（「描いています…」）。前の絵のまま待つので、押したことが伝わっているのを示す */
  private drawingEl: HTMLDivElement | null = null;
  private drawingSince: number | null = null;
  private showDrawing(now: number, moving: boolean) {
    const waiting = !moving && !this.drift && (this._dirty || this.hqPending || this.still.active);
    this.drawingSince = waiting ? (this.drawingSince ?? now) : null;
    const show = this.drawingSince != null && now - this.drawingSince > 700;
    if (show && !this.drawingEl) {
      this.drawingEl = document.createElement('div');
      this.drawingEl.textContent = '描いています…';
      this.drawingEl.style.cssText = 'position:absolute;left:50%;bottom:28px;transform:translateX(-50%);padding:6px 14px;border-radius:999px;background:rgba(28,29,32,.72);color:#fff;font-size:13px;pointer-events:none;z-index:3';
      this.drawingEl.hidden = true;
      this.container.appendChild(this.drawingEl);
    }
    if (!this.drawingEl) return;
    if (show && this.drawingEl.hidden !== false && focusOn('sunView')) {
      // 日照の時刻の帯に重ねない
      const bar = this.container.parentElement?.querySelector<HTMLElement>('.overlay-bar');
      this.drawingEl.style.bottom = bar?.offsetHeight ? `${Math.round(this.container.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + 12)}px` : '28px';
    }
    this.drawingEl.hidden = !show;
  }

  /** 人の操作・移動の演出で動いているか（構図を当てただけ・灯りを替えただけの 1 コマではなく） */
  private userMoving(): boolean {
    return !!this.anim || this.navMode === 'walk' || this.drag != null || this.walkPtrs.size > 0 || this.guide.rotating || this.keys.size > 0 || this.zoomRemain.lengthSq() > 0 || this.fovTo != null || this.doorAnim.size > 0 || performance.now() - this.lastInput < 600;
  }

  /**
   * 時間帯 tod の灯りにして fn を行い、元に戻す（同じ処理の中で戻すので、画面には出ない）。
   * プログラムの違いは灯りの種類と数だけで決まるので、空・環境・材料の色は替えない
   */
  private withLightsOf(tod: DesignOptions['timeOfDay'], fn: () => void) {
    const g = this.groups.lights;
    const keep = g.children.slice();
    const [gv, sv, pv] = [g.visible, this.sun.visible, this.portalGroup.visible];
    const inside = this.cameraInside();
    const tmp = new THREE.Group();
    const design = this.design;
    try {
      this.design = { ...design, timeOfDay: tod };
      const { inner, outer, extra } = this.makeLamps();
      inner.visible = inside;
      outer.visible = !inside;
      tmp.add(inner, outer, ...extra);
      for (const c of keep) g.remove(c);
      g.add(tmp);
      const lit = tod === 'evening' || tod === 'night';
      g.visible = lit || (this.viewMode === 'finish' && inside);
      this.sun.visible = sunInScene(tod, this.sunShare(tod));
      this.portalGroup.visible = this.portalLights.length > 0 && tod !== 'night' && !this.cut && inside;
      fn();
    } finally {
      this.design = design;
      g.remove(tmp);
      clearGroup(tmp);
      for (const c of keep) g.add(c);
      g.visible = gv;
      this.sun.visible = sv;
      this.portalGroup.visible = pv;
    }
  }

  private warmTimes(now: number) {
    const off = shaderGateOff() || (globalThis as { __NO_WARM_TIMES?: boolean }).__NO_WARM_TIMES;
    if (off || !this.state || this.lowPower || this.contextLost || this.quality !== 'high' || this.pdfGroupsHidden || this.cut || this.anim || this.interacting()) return;
    if (this.warming) {
      if (!this.warmGate.ready()) return;
      this.warmed.add(this.warming.key);
      this.warming = null;
      return;
    }
    if (now - this.stillAt < 1500) return;
    const look = JSON.stringify({ ...this.design, timeOfDay: undefined });
    if (this.warmedFor.state !== this.state || this.warmedFor.look !== look) {
      this.warmedFor = { state: this.state, look };
      this.warmed.clear();
    }
    const cur = this.design.timeOfDay;
    const inside = this.cameraInside();
    const group = (t: string) => (t === 'evening' || t === 'night' ? t : 'day');
    for (const tod of ['evening', 'night', 'day'] as const) {
      const key = `${tod}|${inside}`;
      if (group(cur) === tod) this.warmed.add(key);
      if (this.warmed.has(key)) continue;
      this.warming = { key };
      this.warmGate.prepare(this.scene, this.camera, this.composer.readBuffer, (fn) => this.withLightsOf(tod, fn));
      return;
    }
  }

  /**
   * 操作中だけ描画の解像度を落とす（高精細ディスプレイで 1.5 倍 → 1 倍。画素数が半分以下になる）。
   * 影の地図は場面が変わったときにしか描き直さない（autoUpdate = false）ので、重い環境でも解像度は落とさない
   * （以前の 1024 への切り替えは、操作の軽さにはほぼ効かず、影がぼやけて質感だけ落ちていた）
   */
  private setMotionPR(on: boolean) {
    // 操作中は等倍。それでも 1 コマ 30ms を超える重い環境では 0.7 倍まで下げる（止まれば元の精細さで描き直す）
    const want = on ? Math.min(1, this.fullPR()) * (this.motionFrameMs > 30 ? 0.7 : 1) : this.fullPR();
    if (on === this.motionPR && Math.abs(this.renderer.getPixelRatio() - want) < 0.01) return;
    this.motionPR = on;
    if (Math.abs(this.renderer.getPixelRatio() - want) < 0.01) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setPixelRatio(want);
    this.renderer.setSize(w, h, false);
  }

  /** 表示モード（閲覧＝軽快／仕上げ＝高品質）を切り替える */
  setViewMode(mode: 'browse' | 'finish') {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.applyViewMode();
    this.dirty = true;
  }

  /**
   * 表示モードの構造的な違い（閲覧は描く量そのものを減らす）:
   *  - 室内の点光源: 閲覧の昼・朝は消す（太陽・空・環境光だけ。点光源は画素ごとの計算が重い）。夕景・夜景は雰囲気に要るので残す
   *  - 影の解像度: 閲覧 2048、仕上げ 4096
   *  - 画素比: 閲覧は 1（高精細画面でも等倍）、仕上げは 1.5 まで
   */
  private applyViewMode() {
    const browse = this.viewMode === 'browse';
    const size = browse ? 2048 : 4096;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      (this.sun.shadow as unknown as { map: unknown }).map = null;
      // 影の地図は場面が変わるまで描き直さない設定なので、描き直しを予約する（でないと切り替え直後は影が消える）
      this.shadowDirty = true;
    }
    this.applyLightsVisibility();
    this.applyPixelRatio(this.fullPR());
    this.dirty = true;
  }

  /** 室内の点光源を見せるか（外部モデルで隠している間はそちらが優先） */
  private applyLightsVisibility() {
    if (this.pdfGroupsHidden) {
      this.portalGroup.visible = false;
      return;
    }
    const tod = this.design.timeOfDay;
    const needed = tod === 'evening' || tod === 'night';
    const inside = this.cameraInside();
    const baked = this.light.on && inside && !this.cut;
    this.groups.lights.visible = !baked && (needed || (this.viewMode === 'finish' && inside));
    // 室内の灯り: 室内から見るときは下向きの光、外から見るときは窓を灯す全方向の光
    if (this.lampSets && (this.lampSets.inner.visible !== inside || this.lampSets.outer.visible === inside)) {
      this.lampSets.inner.visible = inside;
      this.lampSets.outer.visible = !inside;
      this._dirty = true;
    }
    if (this.gateInside !== inside) {
      // 部屋の中と外で、点ける灯りの組が変わる
      this.gateInside = inside;
      this.gateStale.add('screen').add('composer');
    }
    this.portalGroup.visible = !baked && this.portalLights.length > 0 && tod !== 'night' && !this.cut && this.cameraInside();
    // 歩いて別の部屋へ入ったら、その部屋の窓に付け替える（止まった絵を待たない）
    if (this.portalGroup.visible && this.assignPortals(this.roomAtCamera()?.ri ?? null)) this.probeDirty = true;
  }

  /** 画面の解像度（閲覧は等倍。仕上げは、止まった絵を画面より細かく描いて縮める） */
  private fullPR() {
    const dpr = window.devicePixelRatio || 1;
    if (this.viewMode === 'browse') return Math.min(dpr, 1);
    if (this.lowPower || this.softwareGL) return Math.min(dpr, 1.5);
    // 仕上げ: 止まった絵は、画面より細かく描いて縮める（スーパーサンプリング）。斜めの輪郭のギザギザ・手すりや目地の細い線のちらつき・
    // 陰影の粒が消えて、絵がなめらかになる（書き出しの高品質描画と同じ考え方）。描く画素は 600 万まで・2 倍まで
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    return Math.min(2, Math.max(Math.min(dpr, 2), Math.sqrt(6e6 / (w * h))));
  }

  private applyPixelRatio(pr: number) {
    if (Math.abs(this.renderer.getPixelRatio() - pr) < 0.01) return;
    this.renderer.setPixelRatio(pr);
    this.resize();
  }

  /** 歩く: W/S・↑/↓ 前後、A/D・←/→ 左右、Q/E 下/上、Shift で速く。慣性を付けてなめらかに動き、壁は通り抜けない */
  private walk(dt: number) {
    const walkMode = this.navMode === 'walk';
    const k = this.keys;
    // 揺れのずれを引いて「体の位置」に戻してから計算する（当たり判定・床の高さが揺れで狂わないように）
    this.camera.position.sub(this.bob);
    this.bob.set(0, 0, 0);
    if (walkMode) {
      // ←/→ は向きを変える（人が首と体を回すように、回り始めと止まりぎわをなめらかに）。A/D は横歩き
      const turn = (k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0);
      this.turnVel += (turn * 1.5 - this.turnVel) * (1 - Math.exp(-dt / 0.12));
      if (!turn && Math.abs(this.turnVel) < 0.01) this.turnVel = 0;
      if (this.turnVel) this.lookBy(this.turnVel * dt, 0);
    }
    const f = this.forwardFlat();
    if (walkMode) {
      // 体の向きは、視線より少し遅れて付いてくる（見回しながら歩くと、先に視線が向いてから進む向きが変わる）
      const yaw = Math.atan2(f.x, f.z);
      if (this.bodyYaw == null) this.bodyYaw = yaw;
      let d = yaw - this.bodyYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.bodyYaw += d * (1 - Math.exp(-dt / 0.16));
      f.set(Math.sin(this.bodyYaw), 0, Math.cos(this.bodyYaw));
    }
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const want = new THREE.Vector3();
    if (k.has('w') || k.has('arrowup')) want.add(f);
    if (k.has('s') || k.has('arrowdown')) want.sub(f);
    if (k.has('d') || (!walkMode && k.has('arrowright'))) want.add(r);
    if (k.has('a') || (!walkMode && k.has('arrowleft'))) want.sub(r);
    if (k.has('e')) want.y += 1;
    if (k.has('q')) want.y -= 1;
    // 目線は人の歩く速さ（毎秒 1.3m。Shift で早足）、室内の回転表示は少し速く、外観は建物の大きさに合わせて速く
    const indoor = walkMode || this.camera.position.y < 8;
    const speed = (walkMode ? 1.3 : indoor ? 1.6 : 9) * (k.has('shift') ? (walkMode ? 2 : 2.5) : 1);
    if (want.lengthSq() > 0) want.normalize().multiplyScalar(speed);
    // 慣性: 歩き出しは 0.25 秒ほどかけて速さに乗り、止まるときは 0.22 秒ほどで止まる
    const tau = want.lengthSq() > 0 ? (walkMode ? 0.25 : 0.18) : walkMode ? 0.22 : 0.25;
    const a = 1 - Math.exp(-dt / tau);
    this.walkVel.lerp(want, a);
    if (this.walkVel.lengthSq() < 1e-5 && want.lengthSq() === 0) this.walkVel.set(0, 0, 0);
    const mv = this.walkVel.clone().multiplyScalar(dt);
    // ホイールの前進分は指数的に消化する
    if (this.walkImpulse.lengthSq() > 1e-8) {
      const part = 1 - Math.exp(-dt / 0.12);
      const d = this.walkImpulse.clone().multiplyScalar(part);
      mv.add(d);
      this.walkImpulse.sub(d);
      if (this.walkImpulse.lengthSq() < 1e-6) this.walkImpulse.set(0, 0, 0);
    }
    if (mv.lengthSq() === 0 && !walkMode) return;
    // 壁の通り抜けを防ぐ（壁に沿って滑るように、東西・南北を別々に判定）。
    // 回転表示のまま室内にいるとき（指 2 本の寄り引き・キーでの移動）は、窓のガラスも抜けない
    const occ = !walkMode && this.standingInside() ? this.roomOccluder() : this.occluder();
    if (occ && mv.lengthSq() > 0) {
      const ray = new THREE.Ray();
      const blocked = (d: THREE.Vector3) => {
        const len = d.length();
        if (len < 1e-6) return false;
        for (const dy of [0, -0.9]) {
          ray.origin.copy(this.camera.position).setY(this.camera.position.y + dy);
          ray.direction.copy(d).normalize();
          const hit = occ.bvh.raycastFirst(ray, THREE.DoubleSide);
          if (hit && hit.distance < len + 0.3) return true;
        }
        return (walkMode || occ === this.roomOcc?.occ) && this.furnitureBlocks(d);
      };
      const dx = new THREE.Vector3(mv.x, 0, 0);
      const dz = new THREE.Vector3(0, 0, mv.z);
      if (blocked(dx)) {
        mv.x = 0;
        this.walkVel.x = 0;
        this.walkImpulse.x = 0;
      }
      if (blocked(dz)) {
        mv.z = 0;
        this.walkVel.z = 0;
        this.walkImpulse.z = 0;
      }
    }
    const walked = Math.hypot(mv.x, mv.z);
    if (mv.lengthSq() > 0) {
      this.anim = null;
      this.camera.position.add(mv);
      this.controls.target.add(mv);
      this.camMoved();
      this.autoDoors();
    }
    // 目線モードは床の高さに追従する（階段も上れる）。Q/E で浮いた分はそのまま
    if (walkMode && !k.has('q') && !k.has('e')) {
      const fy = this.floorBelow();
      if (fy != null) {
        const ty = fy + this.eyeHeight;
        const dy = ty - this.camera.position.y;
        if (Math.abs(dy) > 0.002) {
          const step = dy * (1 - Math.exp(-dt / 0.15));
          this.camera.position.y += step;
          this.controls.target.y += step;
          this.camMoved();
        }
      }
    }
    if (walkMode) {
      // 歩幅に合わせた揺れ: 1 歩（約 0.7m）ごとに頭が 2cm ほど上下し、2 歩で左右に 1cm ほど揺れる。歩く速さで強さが決まり、止まると消える
      const v = dt > 0 ? walked / dt : 0;
      const amp = this.walkBob ? Math.min(1.25, v / 1.3) : 0;
      this.bobAmp += (amp - this.bobAmp) * (1 - Math.exp(-dt / 0.18));
      if (this.bobAmp < 1e-3 && amp === 0) this.bobAmp = 0;
      this.stride += walked;
      if (this.bobAmp > 0) {
        const ph = (this.stride / 0.7) * Math.PI;
        const side = Math.sin(ph) * 0.011 * this.bobAmp;
        const fw = this.forwardFlat();
        this.bob.set(-fw.z * side, -Math.abs(Math.sin(ph)) * 0.022 * this.bobAmp, fw.x * side);
        this.camera.position.add(this.bob);
        this.camMoved();
      }
      this.syncWalkTarget();
      if (walked > 0 || this.turnVel) this.onWalkChange?.();
    }
  }

  /**
   * 目線モード: 進む先に家具（床に置いた、ひざより高い物）があるか。敷物・吊戸棚・照明はまたげる／くぐれるので除く。
   * いま家具の中にいる（構図から歩き始めた位置がソファの上など）ときは止めない（抜け出せるように）
   */
  private furnitureBlocks(d: THREE.Vector3): boolean {
    const st = this.state;
    if (!st || !this.design.furniture) return false;
    const at = this.roomAtCamera();
    if (!at) return false;
    const fps = st.occupancy.get(at.ri.room.id);
    if (!fps?.length) return false;
    const p = this.camera.position;
    const floor = at.ri.floorY;
    const R = 0.22;
    const nx = p.x + d.x + Math.sign(d.x) * R;
    const nz = p.z + d.z + Math.sign(d.z) * R;
    for (const fp of fps) {
      if (fp.maxY - floor < 0.3 || (fp.baseY ?? floor) - floor > 0.9) continue;
      const inNow = p.x > fp.minX && p.x < fp.maxX && p.z > fp.minZ && p.z < fp.maxZ;
      if (inNow) continue;
      if (nx > fp.minX && nx < fp.maxX && nz > fp.minZ && nz < fp.maxZ) return true;
    }
    return false;
  }

  /** 画面上のボタン（スマホ）から歩く操作を入れる: 'w' 'a' 's' 'd' を押した／離した */
  pressKey(key: 'w' | 'a' | 's' | 'd' | 'shift' | 'arrowleft' | 'arrowright', on: boolean) {
    if (on) this.keys.add(key);
    else this.keys.delete(key);
    this.dirty = true;
  }

  /** キー操作の受付（入力欄の操作中は除く） */
  private bindKeys() {
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    };
    const WALK = new Set(['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
    window.addEventListener('keydown', (e) => {
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!this.container.getClientRects().length || getComputedStyle(this.container).visibility === 'hidden') return;
      const key = e.key.toLowerCase();
      if (!WALK.has(key)) return;
      this.keys.add(key);
      if (key.startsWith('arrow')) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
  }

  hasSkyDome(): boolean {
    return !!this.skyDome;
  }

  /** 空を球で描く（on）／背景に戻す（off）。球はカメラに追従する */
  useSkyDome(on: boolean) {
    if (on && !this.skyDome) {
      const mat = new THREE.MeshBasicMaterial({ map: this.skyTex ?? undefined, side: THREE.BackSide, fog: false });
      const m = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), mat);
      m.name = 'skydome';
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
      m.userData.noShadow = true;
      m.renderOrder = -1000;
      this.skyDome = m;
      this.scene.add(m);
      this.scene.background = null;
    } else if (!on && this.skyDome) {
      this.scene.remove(this.skyDome);
      this.skyDome.geometry.dispose();
      this.skyDome.material.dispose();
      this.skyDome = null;
      this.scene.background = this.skyTex;
    }
    this.dirty = true;
  }

  /** カメラのいる部屋（その階の床から天井までの高さにいて、部屋の形の中） */
  private roomAtCamera(withVoid = false, p: THREE.Vector3 = this.camera.position) {
    const st = this.state;
    if (!st) return null;
    let best: { ri: (typeof st.meta.rooms)[number]; top: number } | null = null;
    for (const ri of st.meta.rooms) {
      if ((ri.room.type === 'void' && !withVoid) || ri.poly.length < 3) continue;
      const top = ri.floorY + Math.max(2.1, (ri.floor.ceilingHeight ?? 2400) * MM);
      if (p.y < ri.floorY - 0.05 || p.y > ri.floorY + ri.floor.height * MM + 0.05) continue;
      if (!pointInPolygon({ x: p.x, y: p.z }, ri.poly)) continue;
      if (best && Math.abs(best.ri.floorY - ri.floorY) > 0.1 && (this.onSkip(ri) || this.onSkip(best.ri))) {
        // スキップフロアと、その下の部屋が重なる所: 目の下にある、いちばん近い床の部屋
        if (ri.floorY > best.ri.floorY === ri.floorY <= p.y - 1) best = { ri, top };
        continue;
      }
      if (!best || ri.room.area < best.ri.room.area) best = { ri, top };
    }
    return best;
  }

  /** 床が階の床と違う高さにある部屋（スキップフロア） */
  private onSkip(ri: RoomInfo): boolean {
    return Math.abs(ri.floorY - ri.floor.elevation * MM) > 0.05;
  }

  /**
   * いまいる部屋の窓に、面の光（窓からの空の光）を割り当てる。変わったら true。
   * 窓の近くは明るく、奥へ行くほど暗くなる。窓のある壁そのものには当たらない（逆光の壁は暗い）。影は落とさない
   */
  private assignPortals(ri: SceneState['meta']['rooms'][number] | null): boolean {
    if (!this.state) return false;
    const tod = this.design.timeOfDay;
    const key = `${ri?.room.id ?? ''}|${tod}|${this.portalLights.length}|${this.lowKey()}`;
    if (key === this.portalKey) return false;
    this.portalKey = key;
    let list: WindowPortal[] = [];
    if (ri && tod !== 'night') {
      // 吹抜の上の窓（ハイサイド）も、下の部屋の窓として数える
      const voids = this.state!.meta.rooms.filter((o) => o.room.type === 'void' && o.floor.level === ri.floor.level + 1 && pointInPolygon({ x: o.center.x, y: o.center.z }, ri.poly));
      const inRoom = (p: WindowPortal, poly: THREE.Vector2[]) => pointInPolygon({ x: p.pos.x + p.normal.x * 0.35, y: p.pos.z + p.normal.z * 0.35 }, poly);
      list = this.portals
        .filter((p) => (p.level === ri.floor.level && inRoom(p, ri.poly)) || (p.level === ri.floor.level + 1 && voids.some((v) => inRoom(p, v.poly))))
        .sort((a, b) => b.width * b.height - a.width * a.height)
        .slice(0, PORTAL_MAX);
    }
    const L = this.look.portalL * (tod === 'evening' ? 0.4 : tod === 'morning' ? 0.75 : 1) * (this.lowKey() && tod !== 'evening' ? this.look.lowKeyPortal : 1);
    const col = tod === 'evening' ? '#ffd9b0' : tod === 'morning' ? '#f6eef0' : '#eef3ff';
    this.portalLights.forEach((l, i) => {
      const p = list[i];
      if (!p) {
        l.intensity = 0;
        return;
      }
      l.width = p.width;
      l.height = p.height;
      // 室内側へ少し出す: 光は面の表側にしか出ないので、窓枠・窓まわりの壁の小口は光の裏になり、白く光らない
      l.position.copy(p.pos).addScaledVector(p.normal, this.look.portalInset);
      l.lookAt(l.position.clone().add(p.normal).setY(l.position.y - this.look.portalTilt));
      l.color.set(col);
      l.intensity = L;
    });
    return true;
  }

  /**
   * 部屋の映り込みを撮り直す（止まった絵を描く直前）。カメラが室内にいて、場面が変わったか別の部屋へ移ったときだけ。
   * 家具は写さない: 撮った位置のすぐそばの家具は、箱投影で壁いっぱいに引き伸ばされて映ってしまう。映り込みの主役は窓・壁・天井の光
   */
  private updateRoomProbe() {
    const U = roomProbeUniforms;
    const env = this.scene.environment;
    const hit = !this.cut && !this.pdfGroupsHidden && this.cameraInside() ? this.roomAtCamera() : null;
    if (this.assignPortals(hit?.ri ?? null)) this.probeDirty = true;
    // 環境マップと同じ段数の絵にする（シェーダーが同じ関数で引くため）。小さすぎる環境マップのときは使わない
    const size = env?.image ? Math.round((env.image as { height: number }).height / 4) : 0;
    // 指で操作する端末（スマホ・タブレット）では撮らない: 止まるたびに 6 面を描くぶん、次の操作の出だしが遅れる
    if (!hit || size < 64 || this.contextLost || this.lowPower) {
      U.roomProbeOn.value = 0;
      this.probeRoom = '';
      return;
    }
    const { ri } = hit;
    if (!this.probeDirty && this.probeRoom === ri.room.id && this.probeEnv && U.roomProbeOn.value === 1) return;
    if (!this.probeRT || this.probeRT.width !== size) {
      this.probeRT?.dispose();
      this.probeRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
      this.probeCam = new THREE.CubeCamera(0.05, 80, this.probeRT);
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const q of ri.poly) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minZ = Math.min(minZ, q.y);
      maxZ = Math.max(maxZ, q.y);
    }
    // 吹抜の下の部屋は、上の階の天井までを箱にする
    const above = this.state!.meta.rooms.find(
      (o) => o.room.type === 'void' && o.floor.level === ri.floor.level + 1 && pointInPolygon({ x: o.center.x, y: o.center.z }, ri.poly),
    );
    const top = above ? above.floorY + Math.max(2.1, (above.floor.ceilingHeight ?? 2400) * MM) : hit.top;
    const cam = this.probeCam!;
    cam.position.set(ri.center.x, ri.floorY + Math.min(1.3, (top - ri.floorY) * 0.5), ri.center.z);
    const prevTarget = this.renderer.getRenderTarget();
    const furnVisible = this.groups.furniture.visible;
    const restoreShadow = keepShadowDue(this.renderer.shadowMap);
    U.roomProbeOn.value = 0;
    this.groups.furniture.visible = false;
    try {
      cam.update(this.renderer, this.scene);
    } finally {
      this.groups.furniture.visible = furnVisible;
      this.renderer.setRenderTarget(prevTarget);
      if (furnVisible) restoreShadow();
    }
    this.probeEnv?.dispose();
    this.probeEnv = this.pmrem.fromCubemap(this.probeRT.texture);
    U.roomProbeMap.value = this.probeEnv.texture;
    U.roomProbePos.value.copy(cam.position);
    U.roomProbeMin.value.set(minX, ri.floorY, minZ);
    U.roomProbeMax.value.set(maxX, top, maxZ);
    U.roomProbeOn.value = 1;
    this.probeRoom = ri.room.id;
    this.probeDirty = false;
  }

  /**
   * 止まったときの 1 コマ。閲覧モードでも後処理（GTAO の陰影・SMAA の輪郭）込みで描く:
   * 軽さは操作中のコマ（loop 内の素の描画・低い画素比）で稼ぎ、止まった絵は常に質感を残す。
   * 閲覧と仕上げの違いは画素比（1 / 1.5）と影の解像度（2048 / 4096）だけ
   */
  renderFrame(force = false) {
    if (this.still.active) {
      // 段に分けて描いている途中: 同じ控えを使うので、そちらはやめて後でやり直す
      this.still.cancel();
      this._dirty = true;
    }
    this.prepareFrame(force);
    if (this.quality === 'high' || force) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
    this.onAfterRender?.();
  }

  /** 止まった絵を描く直前の用意（空をカメラに合わせる・影・映り込み） */
  private prepareFrame(force = false) {
    // 材料は、遅れて届く素材や仕上げの変更で作り直される。そのたびにガラスの色・外壁の影の面が初期値に戻り、カメラを動かすまで
    // 合わせ直していなかった（撮った 1 枚目の窓だけが、昼の外観なのに白く抜ける）。描く直前に必ず合わせる（同じ値なら何もしない）
    this.applyLightBalance();
    if (this.skyDome) this.skyDome.position.copy(this.camera.position);
    if (this.photoSky) {
      this.photoSky.dome.position.copy(this.camera.position);
      this.photoSky.haze.position.copy(this.camera.position);
    }
    this.flushShadow();
    if (this.quality === 'high' || force) this.updateRoomProbe();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    for (const l of this.dimLabels) l.el.remove();
    this.dimLabels = [];
    this.dragLabelEl?.remove();
    this.renderer.dispose();
  }

  // ------------------------------------------------------------------
  // シーン構築
  // ------------------------------------------------------------------

  setModel(model: BuildingModel) {
    this.probeDirty = true;
    const ext = exteriorForFacade(this.extStyle(), model);
    const reuse = this.reusing();
    const oldFur = reuse ? takeParts(this.groups.furniture) : [];
    const oldLand = reuse ? takeParts(this.groups.landscape) : [];
    for (const g of [this.groups.building, this.groups.roof, this.groups.furniture, this.groups.landscape, this.groups.lights, this.groups.cut]) clearGroup(g);
    this.cutBuilt = null;
    // 天井高の上書き（仕様の調整）
    const ch = this.design.specPatch?.ceilingHeight;
    if (ch) for (const f of model.floors) f.ceilingHeight = Math.min(ch, f.height - 200);
    // 家具を先に置く: アクセントの壁（1 室 1 面）は、テレビを置いた壁を先に選ぶ（建物より前に、家具の位置が要る）
    setKitchenFinish(kitchenFinishOf(interiorFor(this.design).furniture.cabinet.color));
    setFurnitureVocab(interiorFor(this.design));
    this.setFurnitureSpec();
    const furKey = reuse ? partsKey([{ ...model, report: null }, interiorFor(this.design), resolveSpec(this.design.specId, this.design.specPatch)]) : '';
    const sameFur = reuse && oldFur.length && this.furKept?.key === furKey ? this.furKept.fur : null;
    if (!sameFur) disposeParts(oldFur);
    const newFur = sameFur ? null : buildFurniture(model);
    const fur = sameFur ?? newFur!;
    this.furKept = reuse ? { key: furKey, fur: { potRoom: fur.potRoom, items: fur.items, lights: fur.lights, occupancy: fur.occupancy } } : null;
    this.furPlan = { potRoom: fur.potRoom, accentHints: accentHintsOf(fur.items) };
    const { mb, meta } = buildBuilding(model, { accentHints: this.furPlan.accentHints, exterior: ext, spec: resolveSpec(this.design.specId, this.design.specPatch), stairBuild: stairBuildOf(this.design), stairStringer: stairStringerOf(this.design), woodTrim: woodTrimOf(this.design) });
    const resolve = (k: string) => this.registry.get(k);
    // 立面図の張り分け・縦格子
    paintFacade(mb, model);
    paintWalls(mb, model);
    buildFacadeLattices(mb, model);
    this.groups.building.add(mb.build(resolve, { name: 'building' }));
    // 扉は独立した部品にして、ウォークスルーで開閉できるようにする
    this.doors = [];
    for (const info of meta.doors) {
      const group = new THREE.Group();
      group.name = `door:${info.id}`;
      group.userData.walkThrough = info.kind !== 'roll';
      group.add(info.mb.build(resolve, { name: 'door' }));
      this.groups.building.add(group);
      // 閉じた状態の板の中心と床の高さ（歩くモードで「近づいたら開ける」の判定に使う）
      this.poseDoor(info, group, 0);
      group.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(group);
      const at = box.isEmpty() ? info.origin.clone() : box.getCenter(new THREE.Vector3()).setY(box.min.y);
      this.doors.push({ info, group, at });
    }
    this.setDoors(null);
    const roof = buildRoofs(model, ext, this.design.roofOverride, this.design.roofPitch);
    paintFacade(roof.mb, model);
    paintWalls(roof.mb, model);
    this.groups.roof.add(roof.mb.build(resolve, { name: 'roof' }));
    this.edgeLines = [];
    this.rebuildEdges([this.groups.building, this.groups.roof]);
    if (newFur) {
      this.groups.furniture.add(newFur.mb.build(resolve, { name: 'furniture' }));
      this.groups.furniture.add(contactShadows(fur.occupancy, undefined, focusOn('cleanShade') ? floorHeights(model) : undefined));
      // 実物のモデル（観葉植物・ラウンジチェア）は読み込み後に追加
      const gen = ++this.modelGen;
      this.loads.track(
        placeModels(newFur.models, this.groups.furniture, () => gen === this.modelGen).then((n) => {
          if (n) {
            this.light.refresh();
            this.dirty = true;
          }
        }),
      );
    } else {
      // 前と同じ家具。読み込み中の実物のモデルも、そのまま同じ入れ物に入る（modelGen を進めない）
      this.groups.furniture.add(...oldFur);
      this.registry.apply(this.groups.furniture);
    }
    const land = this.addLandscape(model, meta, ext, resolve, oldLand);
    // ガラスは影を落とさない
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && (m.userData.matKey?.startsWith('ext.glass') || m.userData.matKey === 'f.water')) {
        m.castShadow = false;
        m.renderOrder = 2;
      }
    });
    this.state = { model, meta, roof: roof.info, site: land.site, plan: land.plan, lights: fur.lights, occupancy: fur.occupancy };
    this.portals = windowPortals(model, resolveSpec(this.design.specId, this.design.specPatch));
    this.portalKey = '';
    // 空・環境の絵は、すぐ下の updateEnvironment で 1 回だけ作る（以前は fitShadow の中と 2 回作っていた）
    this.fitShadow(undefined, false);
    this.updateInteriorLights();
    this.updateEnvironment();
    // 切断表示中なら、新しい建物で作り直す
    this.setCut(this.cut);
    // 外部の建物（3DS）で置き換え中なら、作り直した PDF の建物もまた隠す
    this.applyExternalReplace();
    this.light.refresh();
    this.dirty = true;
  }

  /** 扉の開き具合を設定（null = 通常表示の状態に戻す）。map に無い扉は閉じる */
  setDoors(open: Map<string, number> | null) {
    this.doorAnim.clear();
    this.doorNear.clear();
    this.doorAuto.clear();
    for (const { info, group } of this.doors) {
      const frac = open ? Math.max(0, Math.min(1, open.get(info.id) ?? 0)) : info.staticOpen;
      this.poseDoor(info, group, frac);
    }
    if (this.doors.length) this.camMoved();
  }

  private poseDoor(info: DoorInfo, group: THREE.Group, frac: number) {
    group.position.copy(info.origin);
    group.rotation.set(0, info.yaw0, 0);
    group.scale.set(1, 1, 1);
    if (info.kind === 'swing') group.rotation.y = info.yaw0 + info.openAngle * frac;
    else if (info.kind === 'roll') group.scale.y = Math.max(0.04, 1 - frac * 0.96); // 巻き取り: 上端のボックスへ縮む
    else group.position.addScaledVector(info.slideDir, info.slideDist * frac);
    group.userData.frac = frac;
  }

  /** クリックで扉を開け閉めする（アニメーション中の扉: id → 目標の開き具合） */
  private doorAnim = new Map<string, number>();
  /** 画面上の点にある扉を開閉する。扉に当たれば true */
  toggleDoorAt(ndc: THREE.Vector2): boolean {
    const d = this.doorAt(ndc);
    if (!d) return false;
    const cur = (d.group.userData.frac as number | undefined) ?? d.info.staticOpen;
    this.doorAnim.set(d.info.id, cur > 0.5 ? 0 : 1);
    this.doorAuto.delete(d.info.id);
    this.dirty = true;
    return true;
  }

  /** 歩いているときに、カーソルの下にある「クリックで動く物」（null = 無い）。画面に「クリックで開く」の札を出すのに使う */
  onWalkHover: ((hit: { kind: DoorInfo['kind']; open: boolean } | null) => void) | null = null;
  private hoverDoor: string | null = null;

  /** 画面上の点にある扉（手前に壁・家具があれば null） */
  private doorAt(ndc: THREE.Vector2) {
    if (!this.doors.length) return null;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    // 見えている面（Mesh）だけを対象にする（稜線の線や非表示の物に当たらないように）
    const shown = (o: THREE.Object3D) => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return (o as THREE.Mesh).isMesh === true;
    };
    const vis = this.doors.filter((d) => shown(d.group) || d.group.visible);
    const hits = rc.intersectObjects(vis.map((d) => d.group), true).filter((x) => shown(x.object));
    if (!hits.length) return null;
    // 扉より手前に壁・家具・外構の物があれば無視（車の向こうのシャッターが開かないように）
    const wall = rc
      .intersectObjects([this.groups.building, this.groups.furniture, this.groups.landscape], true)
      .filter((x) => shown(x.object) && !String(x.object.userData.matKey ?? '').startsWith('ext.glass') && !x.object.userData.noShadow)
      .find((x) => !this.doors.some((d) => d.group === x.object.parent?.parent || d.group === x.object.parent));
    if (wall && wall.distance < hits[0].distance - 0.05) return null;
    let o: THREE.Object3D | null = hits[0].object;
    while (o && !this.doors.some((d) => d.group === o)) o = o.parent;
    return this.doors.find((x) => x.group === o) ?? null;
  }

  private stepDoors(dt: number) {
    if (!this.doorAnim.size) return;
    for (const [id, target] of [...this.doorAnim]) {
      // 板が何枚もある戸（両開き・親子・折れ戸）は、同じ id の板をいっしょに動かす
      let done = true;
      for (const d of this.doors) {
        if (d.info.id !== id) continue;
        const cur = (d.group.userData.frac as number | undefined) ?? d.info.staticOpen;
        const step = dt * 1.6;
        const next = Math.abs(target - cur) <= step ? target : cur + Math.sign(target - cur) * step;
        this.poseDoor(d.info, d.group, next);
        if (d.info.kind === 'roll') this.walkOcc = this.roomOcc = null;
        if (next !== target) done = false;
      }
      if (done) this.doorAnim.delete(id);
    }
    this.camMoved();
  }

  /** 歩くモードで近くにいる戸／そのうち自動で開けた戸（離れたら閉じ直す） */
  private doorNear = new Set<string>();
  private doorAuto = new Set<string>();

  /**
   * 歩くモード: 近づいた開き戸・引戸を自動で開け、離れたら閉じる。
   * 戸は閉じて描く（提案パースの見せ方）ので、そのままだとお客様が体験リンクで歩いたときに戸口で止まってしまう。
   * 手で開け閉めした戸はそのまま（自動で開けた戸だけを閉じ直す）。
   */
  private autoDoors() {
    if (this.navMode !== 'walk' || this.cut || !this.doors.length) return;
    const p = this.camera.position;
    for (const d of this.doors) {
      if (d.info.kind === 'roll') continue;
      const id = d.info.id;
      const was = this.doorNear.has(id);
      const up = p.y - d.at.y;
      const near = up > 0.3 && up < 2.6 && Math.hypot(p.x - d.at.x, p.z - d.at.z) < (was ? 1.9 : 1.35);
      if (near === was) continue;
      if (near) {
        this.doorNear.add(id);
        const cur = (d.group.userData.frac as number | undefined) ?? d.info.staticOpen;
        if (cur < 0.5 && (this.doorAnim.get(id) ?? cur) < 0.5) {
          this.doorAnim.set(id, 1);
          this.doorAuto.add(id);
        }
      } else {
        this.doorNear.delete(id);
        if (this.doorAuto.delete(id)) this.doorAnim.set(id, d.info.staticOpen);
      }
    }
  }

  /** 歩くモードを抜けた・別の構図へ飛んだら、自動で開けた戸を閉じ直す（now: 動きを付けずにすぐ。構図の書き出しに開いた戸が写らないように） */
  private closeAutoDoors(now = false) {
    for (const id of this.doorAuto) {
      for (const d of this.doors) {
        if (d.info.id !== id) continue;
        if (now) {
          this.doorAnim.delete(id);
          this.poseDoor(d.info, d.group, d.info.staticOpen);
        } else this.doorAnim.set(id, d.info.staticOpen);
      }
    }
    this.doorNear.clear();
    this.doorAuto.clear();
    this.dirty = true;
  }

  /** 扉の一覧（経路の計画用） */
  doorInfos(): DoorInfo[] {
    return this.doors.map((d) => d.info);
  }

  /**
   * 外部の正確な建物（groups.external）が PDF の建物に代わるとき（userData.externalReplaces かつ日照ステップ表示中 userData.externalMounted
   * かつ表示中のメッシュがある）、PDF 由来の建物・屋根・家具・室内照明を隠す。条件が外れたら元に戻す（隠していたときだけ戻すので、
   * 断面表示などの状態を壊さない）。メッシュが 1 つも無い（すべて非表示の）3DS では隠さない（建物が何も無い画面にならないように）
   */
  applyExternalReplace() {
    const hide = this.userData.externalReplaces === true && this.userData.externalMounted === true && externalHasVisibleMesh(this);
    if (hide) {
      for (const g of [this.groups.building, this.groups.roof, this.groups.furniture, this.groups.lights]) g.visible = false;
      this.pdfGroupsHidden = true;
    } else if (this.pdfGroupsHidden) {
      this.groups.building.visible = true;
      this.groups.roof.visible = true;
      this.groups.furniture.visible = this.design.furniture;
      this.pdfGroupsHidden = false;
      this.applyLightsVisibility();
    }
    this.dirty = true;
  }

  /** 遮蔽物のキャッシュ（歩行の壁判定・見どころカメラ）を捨てる。外部の建物が変わったときに呼ぶ */
  invalidateOccluders() {
    this.walkOcc = null;
    this.roomOcc = null;
    this.shotCache = null;
    this.dropShotWork();
  }

  /** 外部の建物（groups.external）のワールド bbox（無ければ null）。externalBounds があればそれ（全頂点を歩かない） */
  externalBox(): THREE.Box3 | null {
    if (!this.groups.external.children.length) return null;
    if (this.externalBounds) {
      const b = this.externalBounds();
      return b && !b.isEmpty() ? b : null;
    }
    this.groups.external.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(this.groups.external, true);
    return b.isEmpty() ? null : b;
  }

  /** テイスト変更（屋根形状の変更時のみ屋根を再生成） */
  /** 現在の外観テイスト（軒の出の上書きを反映） */
  extStyle() {
    const e = exteriorFor(this.design);
    const ev = this.design.eaves;
    return ev == null ? e : { ...e, roof: { ...e.roof, eaves: ev, verge: Math.min(e.roof.verge, ev) } };
  }

  setDesign(design: DesignOptions) {
    this.probeDirty = true;
    const prev = this.design;
    this.design = design;
    this.registry.update(exteriorFor(design), interiorFor(design), {
      wallColor: design.wallColorOverride,
      // 室内ドアの色: 手で選んだ色 → コーディネートで選んだ建具の商品 → 壁になじませる（既定）
      doorColor: design.specPatch?.doorColor ?? (design.finishes?.door ? 'preset' : undefined),
      night: design.timeOfDay === 'night',
      evening: design.timeOfDay === 'evening',
      clay: design.clay,
      townLook: this.realTown ? 'color' : design.townLook,
      soffitWood: soffitWoodOf(design),
      accentChosen: design.finishes?.accent,
    });
    if (!this.state) return;
    const ext = exteriorFor(design);
    // 納まりの細かい指定のうち、形に関わるもの。室内ドアの色は材料だけなので、色を選ぶたびに家を作り直さない
    const specShape = (d: DesignOptions) => JSON.stringify({ ...d.specPatch, doorColor: undefined });
    const roofChanged =
      prev.exteriorId !== design.exteriorId || prev.roofOverride !== design.roofOverride || prev.roofPitch !== design.roofPitch || prev.eaves !== design.eaves || prev.specId !== design.specId || specShape(prev) !== specShape(design) || (prev.finishes?.accent ?? '') !== (design.finishes?.accent ?? '');
    // 階段のつくり（コーディネートの「階段」の品目）が変わったら、階段の形を作り直す
    const stairChanged = stairBuildOf(prev) !== stairBuildOf(design) || stairStringerOf(prev) !== stairStringerOf(design) || woodTrimOf(prev) !== woodTrimOf(design);
    if (roofChanged || stairChanged || prev.exteriorId !== design.exteriorId) {
      // 外構・アクセント位置も変わるので建物以外を再構築
      this.setModel(this.state.model);
      return;
    }
    this.registry.apply(this.root);
    // 床の色が変わったら、天井への照り返しの色も合わせる
    this.tintBounce();
    // 家具の形に関わる選択（ダイニングのペンダント・椅子・テーブル、キッチンの扉の濃淡）が変わったら、家具だけ作り直す
    // （素材の入れ替えだけでは、ペンダントの形が前のまま残る）
    const furnKey = (d: DesignOptions) => {
      const i = interiorFor(d);
      return JSON.stringify([i.id.startsWith('hl-'), i.vocab ?? null, isDarkColor(i.furniture.cabinet.color)]);
    };
    if (furnKey(prev) !== furnKey(design)) this.rebuildFurniture(this.state.model);
    if (prev.clay !== design.clay) this.applyEdgeVisibility();
    this.groups.furniture.visible = design.furniture && this.cut == null;
    if (this.cut && prev.furniture !== design.furniture) this.setCut(this.cut);
    if (prev.timeOfDay !== design.timeOfDay) {
      this.updateInteriorLights();
      // 太陽の強さ・照り返しは時間帯で決まる。空と環境の絵だけ替えると、夜の空の下で家が昼の日差しに照らされたままだった
      this.setSunDirection(this.sunDir);
    }
    this.light.refresh();
    this.applyLightsVisibility();
    void ext;
    this.dirty = true;
  }

  /**
   * 影の範囲（平行光源の正射影カメラ）を建物に合わせる。
   * PDF の建物（meta.bbox）と外部の建物（groups.external、日照ステップ表示中 = 見えているときだけ）の和にさらに extra を加えた箱を囲む。
   * setModel から毎回呼ばれるので、外部の建物を足した後も setModel で範囲が戻ることはない。
   * 見えていない 3DS（他のステップ）は範囲に入れない（単位違いで巨大なままの 3DS が PDF の建物の影を粗くしないように）
   */
  fitShadow(extra?: THREE.Box3, envUpdate = true) {
    if (!this.state) return;
    const b = this.state.meta.bbox.clone();
    const ext = this.userData.externalMounted === true || this.groups.external.visible ? this.externalBox() : null;
    if (ext) b.union(ext);
    if (extra && !extra.isEmpty()) b.union(extra);
    const c = b.getCenter(new THREE.Vector3());
    // 鳥瞰で街並みが出ているときは、まわりの家にも影が付く広さに（syncShadowWide）
    const r = Math.max(b.max.x - b.min.x, b.max.z - b.min.z) * 0.5 + 7 + (this.shadowWide ? 42 : 0);
    this.fitShadowTo(c, r, envUpdate);
  }

  /**
   * 影の届く距離 (m): 太陽（平行光源）を影の中心からこの距離に置き、奥行きは 2.5 倍まで描く。既定 80 m（敷地のまわりの建物）。
   * 日照の地形（丘の影が 300 m 先から届く）では SunContext が伸ばす。横の広さ（radius）は変えない:
   * 敷地に影を落とす物は太陽から見て敷地の後ろに並ぶので、横に広げなくても入る（影の解像度を落とさない）
   */
  private shadowReach = 80;

  /** 影の届く距離を変える（fitShadow で使う。すぐ影の範囲を作り直す） */
  setShadowReach(reach: number) {
    const r = Math.max(40, Math.min(2000, reach));
    if (Math.abs(r - this.shadowReach) < 0.5) return;
    this.shadowReach = r;
    this.fitShadow();
  }

  /**
   * 日照の画面の影の範囲（入れると、建物と視点に合わせた箱で影を描く）。radius = 影を描く円の半径、y0・y1 = 影を受ける物の低い所と高い所、
   * top = 影を落とす物のいちばん高い所。null で今までの範囲に戻す
   */
  private sunCoverage: { radius: number; y0: number; y1: number; top: number } | null = null;
  setSunCoverage(c: { radius: number; y0: number; y1: number; top: number } | null) {
    const p = this.sunCoverage;
    if (p === c || (p && c && Math.abs(p.radius - c.radius) < 0.1 && Math.abs(p.y0 - c.y0) < 0.1 && Math.abs(p.y1 - c.y1) < 0.1 && Math.abs(p.top - c.top) < 0.1)) return;
    this.sunCoverage = c;
    this.fitShadow(undefined, false);
  }

  /** 影の範囲を中心 center・半径 radius (m) の箱にする */
  fitShadowTo(center: THREE.Vector3, radius: number, envUpdate = true) {
    const r = Math.max(1, radius);
    const c = center.clone();
    this.shadowCenter = c;
    const cam = this.sun.shadow.camera;
    cam.left = -r;
    cam.right = r;
    cam.top = r;
    cam.bottom = -r;
    cam.near = 0.5;
    cam.far = this.shadowReach * 2.5;
    cam.updateProjectionMatrix();
    if (!this.sunCoverage) this.sun.shadow.normalBias = 0.03;
    this.sun.target.position.copy(c);
    this.setSunDirection(this.sunDir, envUpdate);
    this.updateTownCasters();
  }

  /** 太陽の強さの割合（夜は 0。地平線の近くで弱まる） */
  private sunShare(tod: DesignOptions['timeOfDay'], dir = this.sunDir): number {
    return tod === 'night' ? 0 : Math.max(0, Math.min(1, Math.asin(dir.y) / 0.12));
  }
  /** 太陽の高さから決まる日差しの色（低いほど暖かい） */
  private static sunTint(elev: number): [number, number, number] {
    const warm = 1 - Math.min(1, Math.max(0, elev / 0.6));
    return [1, 0.93 - 0.25 * warm, 0.84 - 0.45 * warm];
  }
  /** その向きに太陽があるときの、屋外の日差しの強さと色（画面の外観と同じ値。光を焼くときに使う） */
  outdoorSun(dir: THREE.Vector3): { e: number; color: [number, number, number] } {
    return { e: 5.5 * this.sunShare(this.design.timeOfDay, dir) * this.look.extSun, color: Viewer.sunTint(Math.asin(dir.y)) };
  }

  setSunDirection(dir: THREE.Vector3, envUpdate = true) {
    this.probeDirty = true;
    this.sunDir.copy(dir).normalize();
    const b = this.state?.meta.bbox;
    const c = this.shadowCenter ? this.shadowCenter.clone() : b ? b.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(this.sunDir, this.shadowReach);
    const cov = this.sunCoverage;
    if (cov && this.sunDir.y > 0.01) {
      const box = fitCasterBox(this.sunDir, { x: c.x, z: c.z, ...cov }, cov.top, this.shadowReach > 80 ? { least: this.shadowReach } : undefined);
      this.sun.position.set(...box.position);
      this.sun.target.position.set(...box.target);
      const { left, right, top, bottom, near, far } = box;
      Object.assign(this.sun.shadow.camera, { left, right, top, bottom, near, far });
      this.sun.shadow.camera.updateProjectionMatrix();
      // 影の浮き・縞は、奥行きの実寸 2cm と、面に沿って影の画素 1.5 個ぶんの逃げで抑える
      this.sun.shadow.bias = -0.02 / (far - near);
      this.sun.shadow.normalBias = Math.min(0.08, (1.5 * 2 * cov.radius) / this.sun.shadow.mapSize.x);
    }
    const elev = Math.asin(this.sunDir.y);
    const night = this.design.timeOfDay === 'night';
    const k = this.sunShare(this.design.timeOfDay);
    this.sun.color.setRGB(...Viewer.sunTint(elev));
    this.lightBase.sun = 5.5 * k;
    this.sun.visible = sunInScene(this.design.timeOfDay, k);
    this.lightBase.hemi = night ? 0.03 : 0.08 + 0.12 * Math.min(1, Math.max(0, elev * 3));
    // 照り返し: 日中は床（明るいオーク・タイル）が太陽と空に照らされて天井を照らす。夕景は暖かく弱く、夜は室内灯だけ
    const evening = this.design.timeOfDay === 'evening';
    // 物理的な光の単位（拡散反射で 1/π になる）なので、天井を壁と同じ明るさにするには 2 前後が要る
    this.lightBase.bounce = night ? 0.08 : evening ? 0.6 : 0.8 + 1.4 * Math.min(1, Math.max(0, elev * 3));
    this.tintBounce();
    this.light.sync();
    if (envUpdate) this.updateEnvironment();
    else this.placePhotoSky();
    this.applyLightBalance(true);
    this.dirty = true;
  }

  updateEnvironment(sunDisk = false) {
    this.probeDirty = true;
    const mode = this.design.timeOfDay;
    this.skyTex?.dispose();
    this.skyTex = makeSkyTexture({ sunDir: this.sunDir, mode, sunDisk, width: 512 });
    this.envRT?.dispose();
    this.envRT = this.pmrem.fromEquirectangular(this.skyTex);
    this.scene.environment = this.envRT.texture;
    this.envIndoorRT?.dispose();
    const indoorTex = makeNeutralEnvTexture(mode);
    this.envIndoorRT = this.pmrem.fromEquirectangular(indoorTex);
    indoorTex.dispose();
    if (this.skyDome) {
      this.skyDome.material.map = this.skyTex;
      this.skyDome.material.needsUpdate = true;
      this.scene.background = null;
    } else this.scene.background = this.skyTex;
    this.lightBase.env = mode === 'night' ? 0.28 : mode === 'morning' ? 0.6 : 0.66;
    this.exposureBase = mode === 'night' ? 1.5 : mode === 'evening' ? 1.2 : mode === 'morning' ? 1.1 : 1.0;
    // 露出は applyLightBalance が決める（室内では壁の明るさで補正する）
    this.applyLightBalance(true);
    this.applyHaze();
    this.syncPhotoSky();
    this.dirty = true;
  }

  /**
   * 遠くほど空気に溶けるかすみ（奥行き感。室内の距離では効かない）。朝は濃い。
   * 実写の空のときは、空の地平線の色に合わせて濃くする（30 m 先で 3%、100 m で 3 割、250 m でほぼ空の色）:
   * 街並みの奥と地面の端が空に溶け、地平線まで何もない地面に見えない。
   * 日照の検討（実際の街・地形を遠くまで見る）では薄いまま
   */
  /**
   * 実在の街（日照の周辺建物）を見ているあいだ: 周辺の建物を色付き（壁はベージュ〜グレー、屋根は濃い色）で描き、かすみを薄くする。
   * パースの想定の隣家は「淡い量塊」（主役を引き立てる白い箱）だが、同じ見せ方を実在の街に使うと、白い箱が航空写真に溶け、
   * 遠くはかすみで消えて「建物があまり建っていない」ように見えていた
   */
  private realTown = false;
  setRealTown(on: boolean) {
    if (this.realTown === on) return;
    this.realTown = on;
    this.setDesign({ ...this.design });
    this.applyHaze();
    this.dirty = true;
  }

  /** カメラが室内にあるときのかすみ（applyLightBalance が切り替える） */
  private hazeInside = false;
  private applyHaze() {
    const mode = this.design.timeOfDay;
    const ps = this.photoSky && this.photoSky.mode === mode ? this.photoSky : null;
    const col = new THREE.Color(mode === 'night' ? '#0a0d14' : mode === 'evening' ? '#d9b79a' : mode === 'morning' ? '#e3e2e6' : '#cfd6dc');
    let d = mode === 'morning' ? 0.0036 : 0.0024;
    if (ps) {
      col.copy(ps.hdri.horizon).multiplyScalar(this.photoSkyIntensity(ps.hdri));
      // かすみが白く飛ばないように、明るさに上限
      const l = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
      const cap = mode === 'night' ? 0.06 : 0.82;
      if (l > cap) col.multiplyScalar(cap / l);
      d = mode === 'night' ? 0.004 : mode === 'morning' ? 0.0075 : 0.0058;
      if (mode === 'morning' && clearMorning()) {
        // 朝: 地平線の近くが、朝日でうすい桃色〜クリーム色に染まる
        const l1 = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
        col.lerp(new THREE.Color(1.24 * l1, 0.95 * l1, 0.76 * l1), 0.75);
        d = 0.0062;
      }
      ps.haze.material.color.copy(col);
    }
    // 実在の街は遠く（300m 先の高台の建物）まで見せる: 100m で 2%、300m で 2 割だけ空に溶かす
    if (this.realTown) d = Math.min(d, 0.0016);
    if (this.hazeInside && mode !== 'night') {
      // 室内から見る外: 室内の明るさに露出を合わせた写真では、外は明るくかすむ。窓のすぐ外の庭（8m まで）ははっきり見せ、
      // 道路の向かい・隣家（20m より先）は空に溶かす。想定の街並みの箱が、窓の外にくっきり並ぶと作り物に見えていた
      d = Math.max(d, 0.022);
      col.lerp(new THREE.Color('#ffffff'), 0.35);
    }
    if (this.planLook) d = 0;
    if (!this.scene.fog) this.scene.fog = new THREE.FogExp2(col, d);
    else {
      (this.scene.fog as THREE.FogExp2).color.copy(col);
      (this.scene.fog as THREE.FogExp2).density = d;
    }
  }

  /**
   * 実写の空の明るさ: 空の明るさの中央値（青空・雲の間の空の地の色）を、時間帯ごとの決まった明るさにそろえる。
   * 写真ごとに太陽の強さが違うので、照度（太陽込み）でそろえると夕景・夜の空が白く飛ぶ
   */
  private photoSkyIntensity(h: Hdri): number {
    const tod = this.design.timeOfDay;
    const target = tod === 'night' ? 0.03 : tod === 'evening' ? 0.24 : tod === 'morning' && !clearMorning() ? 0.4 : 0.34 * this.look.skyGain;
    return Math.min(6, target / Math.max(0.002, h.skyMedian));
  }

  hasPhotoSky(): boolean {
    return !!this.photoSky;
  }

  /** 画面の空に実写の空を使う／使わない（日照の検討では使わない） */
  setPhotoSky(on: boolean) {
    if (this.photoSkyOn === on) return;
    this.photoSkyOn = on;
    this.syncPhotoSky();
    this.applyHaze();
    this.dirty = true;
  }

  private removePhotoSky() {
    const ps = this.photoSky;
    if (!ps) return;
    this.scene.remove(ps.dome, ps.haze);
    ps.dome.geometry.dispose();
    ps.dome.material.dispose();
    ps.haze.geometry.dispose();
    ps.haze.material.map?.dispose();
    ps.haze.material.dispose();
    this.photoSky = null;
  }

  /** 実写の空を、いまの時間帯のものにする（読み込みは 1 回だけ。読めない環境では手続きの空のまま） */
  private syncPhotoSky() {
    const mode = this.design.timeOfDay;
    const want = this.photoSkyOn && !this.design.clay;
    if (this.photoSky && (!want || this.photoSky.mode !== mode)) {
      // 時間帯が変わった・使わなくなった: 前の時間帯の空は、すぐ外す（昼の空のまま夕景を描かない）
      this.removePhotoSky();
      this.applyHaze();
    }
    if (!want) {
      this.photoSkyToken++;
      return;
    }
    if (this.photoSky) {
      this.placePhotoSky();
      return;
    }
    const token = ++this.photoSkyToken;
    void loadHdri(mode).then((h) => {
      if (!h || token !== this.photoSkyToken || this.design.timeOfDay !== mode || !this.photoSkyOn || this.design.clay) return;
      this.installPhotoSky(h, mode);
    });
  }

  /**
   * いまの時間帯の実写の空が画面に出るまで待つ（書き出しの前に呼ぶ）。
   * @returns 実写の空で描いているか（読めない環境・白模型・日照の検討では false）
   */
  async ensurePhotoSky(): Promise<boolean> {
    const mode = this.design.timeOfDay;
    if (!this.photoSkyOn || this.design.clay) return false;
    if (this.photoSky?.mode === mode) return true;
    const h = await loadHdri(mode);
    if (!h || this.design.timeOfDay !== mode || !this.photoSkyOn || this.design.clay) return this.photoSky?.mode === this.design.timeOfDay;
    if (this.photoSky?.mode !== mode) this.installPhotoSky(h, mode);
    return true;
  }

  private installPhotoSky(h: Hdri, mode: string) {
    this.photoSkyToken++;
    this.removePhotoSky();
    const tex = hdriScreenTexture(h, mode as SkyMode);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(860, 64, 32), new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, fog: false, depthWrite: false }));
    dome.name = 'photoSky';
    // 空のかすみ（placePhotoSky が色と割合を入れる）: 写真の色 × 明るさ のあとで、明るい水色へ寄せる
    // 色の寄せ（uSkyTint）は、青い所ほど強く掛ける: 雲の白はそのまま、空の青だけ水色へ
    const wash = { value: new THREE.Vector4(0, 0, 0, 0) };
    const tint = { value: new THREE.Vector3(1, 1, 1) };
    dome.userData.wash = wash;
    dome.userData.tint = tint;
    dome.material.onBeforeCompile = (sh) => {
      sh.uniforms.uSkyWash = wash;
      sh.uniforms.uSkyTint = tint;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uSkyWash;\nuniform vec3 uSkyTint;')
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
	{
		vec3 skyC = diffuseColor.rgb;
		float skyMx = max( skyC.r, max( skyC.g, skyC.b ) );
		float skyMn = min( skyC.r, min( skyC.g, skyC.b ) );
		float skySat = ( skyMx - skyMn ) / max( skyMx, 1e-4 );
		skyC = mix( skyC, skyC * uSkyTint, smoothstep( 0.04, 0.4, skySat ) );
		diffuseColor.rgb = mix( skyC, uSkyWash.rgb, uSkyWash.a * mix( 0.35, 1.0, smoothstep( 0.0, 0.3, skySat ) ) );
	}`,
        );
    };
    // 地平線のかすみ: 地平線より下は空の地平線の色で塗り、上へ向かって透ける（仰角 9° で消える）
    const R = 840;
    const lo = R * Math.tan((7 * Math.PI) / 180);
    const hi = R * Math.tan((9 * Math.PI) / 180);
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 128;
    const g = c.getContext('2d')!;
    const img = g.createImageData(2, 128);
    for (let y = 0; y < 128; y++) {
      // キャンバスの上の行 = 帯の上端
      const hgt = (1 - (y + 0.5) / 128) * (lo + hi) - lo;
      const t = Math.max(0, Math.min(1, hgt / hi));
      const a = Math.pow(1 - t, 2.2);
      for (let x = 0; x < 2; x++) {
        const i = (y * 2 + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
        img.data[i + 3] = Math.round(a * 255);
      }
    }
    g.putImageData(img, 0, 0);
    const grad = new THREE.CanvasTexture(c);
    grad.colorSpace = THREE.NoColorSpace;
    const hazeGeo = new THREE.CylinderGeometry(R, R, lo + hi, 64, 1, true);
    hazeGeo.translate(0, (hi - lo) / 2, 0);
    const haze = new THREE.Mesh(hazeGeo, new THREE.MeshBasicMaterial({ map: grad, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    haze.name = 'photoHaze';
    for (const m of [dome, haze] as THREE.Mesh[]) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
      m.userData.noShadow = true;
      m.userData.sky = true;
      m.raycast = () => {};
      m.layers.set(1);
    }
    dome.renderOrder = -999;
    haze.renderOrder = -998;
    this.photoSky = { dome, haze, mode, hdri: h };
    this.scene.add(dome, haze);
    this.placePhotoSky();
    this.applyHaze();
    this.dirty = true;
  }

  /** 実写の空の向き（写真の太陽の方位を、いまの太陽の方位に合わせる）と明るさ */
  private placePhotoSky() {
    const ps = this.photoSky;
    if (!ps) return;
    const sd = this.sunDir;
    ps.dome.rotation.y = ps.hdri.sunAzimuth - (this.design.timeOfDay === 'night' && !smallMoon() ? 0 : Math.atan2(sd.z, sd.x));
    const si = this.photoSkyIntensity(ps.hdri);
    // 昼の空: 写真の濃い青は、階調（ACES）を通すと紫がかって暗く沈む。赤みを少し引いて、明るい水色の空に
    ps.dome.material.color.setScalar(si);
    const tint = (ps.dome.userData.tint as { value: THREE.Vector3 }).value;
    const morning = this.design.timeOfDay === 'morning' && clearMorning();
    if (this.design.timeOfDay === 'day' || morning) tint.set(this.look.skyTint[0], this.look.skyTint[1], this.look.skyTint[2]);
    else tint.set(1, 1, 1);
    // かすみの色: 空の地の明るさ（中央値をそろえた目標）の、少し明るい水色
    const wash = (ps.dome.userData.wash as { value: THREE.Vector4 }).value;
    const sky = 0.34 * this.look.skyGain;
    if (this.design.timeOfDay === 'day') wash.set(sky * this.look.skyWashTint[0], sky * this.look.skyWashTint[1], sky * this.look.skyWashTint[2], this.look.skyWash);
    // 朝: 昼より淡く、うすい水色の空（まだ日が低い）
    else if (morning) wash.set(sky * 0.98, sky * 1.16, sky * 1.34, 0.5);
    else wash.set(0, 0, 0, 0);
    ps.dome.position.copy(this.camera.position);
    ps.haze.position.copy(this.camera.position);
  }

  // ------------------------------------------------------------------
  // 演出
  // ------------------------------------------------------------------
  private revealToken = 0;
  /** g = 影を落とす物（家・塀・生垣・木・車）、flat = 区画の地面（家を隠しても残す = 空き地に見える）、cast = いま影を落としているか */
  private town: { g: THREE.Group; flat: THREE.Group; box: THREE.Box3; solid: THREE.Box3 | null; trees: TownTree[]; cast: boolean }[] = [];
  /** 街並みの道路（裏の道・横の道・向かいの縁石）。街並みと一緒に出し入れする */
  private townRoads: THREE.Group | null = null;
  private townVisible = true;
  townShown(): boolean {
    return this.townVisible;
  }
  /** 隣家（想定の街並み）の表示。日照では実際の周辺建物を使うので消す */
  setTownVisible(on: boolean) {
    if (this.planLook) this.setPlanLook(false);
    this.townVisible = on;
    // 「地面だけ」は日照の画面の間だけの表示。どの画面も入るときにここを通るので、ここで戻す
    this.townGroundOnly = false;
    this.cullTown();
    this.dirty = true;
  }
  /**
   * 想定の街並みのうち、区画の地面と道路だけを出す（家・塀・生垣・木・車は出さない）。
   * 日照の画面で、実際の周辺（建物・航空写真・地形）を取る前の下敷きに使う: 平らな緑の地面だけだと殺風景だが、
   * 想像の家を建てると「実在しない建物の影」が計画建物に落ちてしまう。地面と道だけなら影は変わらない。
   */
  private townGroundOnly = false;
  setTownGround(on: boolean) {
    if (this.townGroundOnly === on) return;
    this.townGroundOnly = on;
    this.cullTown();
    this.dirty = true;
  }
  /**
   * 3D 間取り図の見せ方（海外の 3D フロアプランの見せ方）: 敷地・庭・街並み・空を消し、
   * 明るい無地の台の上に、輪切りにした階だけを置く。部屋のつながりと広さだけが目に入る。
   * 構図（Shot.plan）を当てたときだけ入り、ほかの構図・輪切りの解除・街並みの切り替えで元に戻す
   */
  private planLook = false;
  private planSaved: { town: boolean; landscape: boolean; context: boolean } | null = null;
  private planStage: THREE.Group | null = null;
  private planCapColor: number | null = null;
  /** 3D 間取り図では部屋名の札を小さく（図面の文字のように。札が壁や家具を隠さない） */
  private scalePlanLabels(k: number) {
    this.groups.cut.traverse((o) => {
      if ((o as THREE.Sprite).isSprite && o.userData.labelPriority != null) o.scale.multiplyScalar(k);
      if (o.userData.note) o.visible = this.noteShown(o);
    });
  }
  /** 3D 間取り図の台の高さ: 地下の階を見せるときは、その階の床の下まで下げる（GL の高さのままだと、台が地下の階を覆って真っ白になる） */
  private placePlanStage() {
    const floor = this.planStage?.children[1];
    if (!floor) return;
    const lv = this.cut && 'level' in this.cut ? this.cut.level : null;
    const f = lv != null ? this.state?.model.floors.find((x) => x.level === lv) : undefined;
    floor.position.y = (f && f.level < 1 ? Math.min(0, f.elevation * MM - 0.3) : 0) - 0.02;
  }
  planLookOn(): boolean {
    return this.planLook;
  }
  setPlanLook(on: boolean) {
    if (on === this.planLook) return;
    this.planLook = on;
    if (on) {
      this.planSaved = { town: this.townVisible, landscape: this.groups.landscape.visible, context: this.groups.context.visible };
      this.townVisible = false;
      this.groups.landscape.visible = false;
      this.groups.context.visible = false;
      if (!this.planStage) {
        const g = new THREE.Group();
        g.name = 'plan-stage';
        // 背景: 空・遠くの物を隠す無地の球（霞の円筒より内側）
        const back = new THREE.Mesh(new THREE.SphereGeometry(260, 32, 16), new THREE.MeshBasicMaterial({ color: '#f4f3f0', side: THREE.BackSide, fog: false, toneMapped: false }));
        back.userData.noShadow = true;
        back.renderOrder = -900;
        // 台: 影を受ける明るい床（建物の影が柔らかく落ちて、模型が浮かない）
        const floor = new THREE.Mesh(new THREE.CircleGeometry(240, 64), new THREE.MeshStandardMaterial({ color: '#ecebe7', roughness: 1, metalness: 0 }));
        floor.rotation.x = -Math.PI / 2;
        floor.position.y = -0.02;
        floor.receiveShadow = true;
        g.add(back, floor);
        this.planStage = g;
      }
      this.scene.add(this.planStage);
      this.placePlanStage();
      this.scalePlanLabels(PLAN_LABEL_SCALE);
      // 壁の切り口（天端）を濃い色で締める: 海外の 3D 間取り図のように、壁の線が図面の線として読める
      const cap = this.registry.has('cut.face') ? (this.registry.get('cut.face') as THREE.MeshStandardMaterial) : undefined;
      if (cap?.color) {
        this.planCapColor = cap.color.getHex();
        cap.color.set(PLAN_CAP_COLOR);
      }
    } else {
      this.scalePlanLabels(1 / PLAN_LABEL_SCALE);
      const cap = this.registry.has('cut.face') ? (this.registry.get('cut.face') as THREE.MeshStandardMaterial) : undefined;
      if (cap?.color && this.planCapColor != null) cap.color.setHex(this.planCapColor);
      this.planCapColor = null;
      if (this.planStage) this.scene.remove(this.planStage);
      const sv = this.planSaved;
      if (sv) {
        this.townVisible = sv.town;
        this.groups.landscape.visible = sv.landscape;
        this.groups.context.visible = sv.context;
      }
      this.planSaved = null;
    }
    // 図面のように澄んだ絵に: 方位の印（リングと円盤。N の文字は札と一緒に消えて、灰色の円盤だけが建物の外に残っていた）を出さず、
    // 光のにじみ・周辺減光を掛けない（白い台の上では全体が白くかすむ）
    this.placeNorthMarker();
    this.tintPlanRoof();
    this.bloom.enabled = this.screenFinish && !this.lowPower && !this.planFlat();
    (this.grade.uniforms as Record<string, { value: number }>).vignette.value = this.planFlat() ? 0 : this.look.vignette;
    this.cullTown();
    this.applyHaze();
    this.declutterLabels();
    this.dirty = true;
  }
  /**
   * 3D 間取り図で、下の階の屋根（下屋。その階の間取りではない物）を淡い無地にする。
   * 濃い屋根材のままだと、画面の 1/4 を占める黒い面になって、間取りより先に目に入っていた。消すと下の階の部屋が透けるので、形は残す
   */
  private planRoofMat: THREE.MeshStandardMaterial | null = null;
  private tintPlanRoof() {
    const on = this.planFlat();
    const pale = (this.planRoofMat ??= new THREE.MeshStandardMaterial({ color: '#cdccc8', roughness: 1, metalness: 0 }));
    this.groups.cut.getObjectByName('cut-roof')?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (on && !m.userData.planOrigMat) {
        m.userData.planOrigMat = m.material;
        m.material = pale;
      } else if (!on && m.userData.planOrigMat) {
        m.material = m.userData.planOrigMat as THREE.Material;
        delete m.userData.planOrigMat;
      }
    });
  }
  /** 3D 間取り図を、図面のように澄んだ絵で見せている間か（scene/planLabels.ts の planLookClean） */
  private planFlat(): boolean {
    return this.planLook && planLookClean();
  }
  /** 植栽（木＋足もと、低木）1 つずつ。x・z = 根もと、r = 枝張り、top = いちばん高い所 */
  private plants: { g: THREE.Group; x: number; z: number; r: number; top: number }[] = [];
  /** 高さのある外構の添景（塀・生垣・手で置いた物）1 つずつ */
  private siteProps: { g: THREE.Group; box: THREE.Box3 }[] = [];
  /**
   * 切断表示のとき、切った手前（カメラの側）にある植栽・添景を隠す。
   *  - 断面: 切断面より取り除く側に掛かる木・塀は描かない（切り口の前に立って、室内を隠す）
   *  - 輪切り: 切る高さより高い木のうち、カメラから見て建物の上に重なるものは描かない
   * 何を隠すかは plantSpace.ts の hiddenForCut が決める（globalThis.__NO_PLANT_CUT で、切断表示でも全部描く元の振る舞い）
   */
  private cullPlants() {
    const cut = this.cut;
    const lvlFloor = cut && 'level' in cut ? this.state?.model.floors.find((f) => f.level === cut.level) : undefined;
    const spec = cut && 'section' in cut ? { section: cut.section } : lvlFloor ? { cutY: lvlFloor.elevation * MM + CUT_HEIGHT } : null;
    const hide = hiddenForCut(this.plants, this.siteProps, spec, this.camera.position, this.state?.meta.bbox);
    const apply = (g: THREE.Group, show: boolean) => {
      if (g.visible !== show) {
        g.visible = show;
        this.dirty = true;
      }
    };
    this.plants.forEach((pl, i) => apply(pl.g, !hide.plants[i]));
    this.siteProps.forEach((pr, i) => apply(pr.g, !hide.props[i]));
  }

  /** カメラと建物の間に入る隣家、カメラに近すぎる隣家は隠す（視界を塞がない） */
  /** 遠景の木立の帯（カメラが帯の外に出たら描かない。cullTown） */
  private distantBand: THREE.Mesh | null = null;
  private cullTown() {
    // 遠景の木立: 帯の外から低い目線で見ると、帯が家の手前に立って家を隠す。外に居るあいだは描かない
    const band = this.distantBand;
    if (band) {
      const show = !outsideDistantBand(this.camera.position, band.position.x, band.position.z);
      if (band.visible !== show) {
        band.visible = show;
        this.dirty = true;
      }
    }
    this.cullPlants();
    const ground = this.townVisible || this.townGroundOnly;
    if (this.townRoads && this.townRoads.visible !== ground) {
      this.townRoads.visible = ground;
      this.dirty = true;
    }
    if (!this.town.length) return;
    this.syncShadowWide();
    const cam = this.camera.position;
    const tgt = this.controls.target;
    const ray = new THREE.Ray(cam.clone(), tgt.clone().sub(cam).normalize());
    const dist = cam.distanceTo(tgt);
    const hit = new THREE.Vector3();
    // カメラから家へ向かう視線（家のまん中と、4 つの面のまん中）。人が動かした視点で、家が画面にあり、外から見ているときだけ
    // （置いた構図・撮影の絵は、これまでどおり）
    const sight: { ray: THREE.Ray; len: number; wide: boolean }[] = [];
    const hb = this.state?.meta.bbox;
    if (this.townVisible && this.guide?.active && hb && !hb.containsPoint(cam) && boxInView(hb, cam, this.camera.quaternion, this.camera.fov, this.camera.aspect)) {
      const c = hb.getCenter(new THREE.Vector3());
      for (const p of [c, new THREE.Vector3(hb.min.x, c.y, c.z), new THREE.Vector3(hb.max.x, c.y, c.z), new THREE.Vector3(c.x, c.y, hb.min.z), new THREE.Vector3(c.x, c.y, hb.max.z)]) {
        const len = p.distanceTo(cam);
        if (len > 2) sight.push({ ray: new THREE.Ray(cam.clone(), p.clone().sub(cam).divideScalar(len)), len, wide: p === c });
      }
    }
    for (const t of this.town) {
      let show = this.townVisible;
      if (show) {
        // カメラが区画の中（または 1 m 以内）: 生垣・庭木が目の前に来るので、区画の物を隠す
        if (t.box.clone().expandByScalar(1).containsPoint(cam)) show = false;
        // 視線（カメラ → 注視点）が家のそばを通る: 建物を塞ぐので隠す
        else if (t.solid && ray.intersectBox(t.solid.clone().expandByScalar(3), hit) && hit.distanceTo(cam) < dist - 1) show = false;
        // カメラと家の間に立つ: 家を隠すので隠す（引いていって向かいの家並みの裏へ回っても、家が見える）
        else if (t.solid && sight.some((r) => r.ray.intersectBox(r.wide ? t.solid!.clone().expandByScalar(3) : t.solid!, hit) && hit.distanceTo(cam) < r.len - 1)) show = false;
        // 高い視点（鳥瞰）では、カメラの足元からカメラと建物の中ほどまでにある家は隠す（手前の屋根が画面を塞ぐ）
        else if (t.solid && cam.y > 7) {
          const c = t.solid.getCenter(hit);
          const to = new THREE.Vector3(c.x - cam.x, 0, c.z - cam.z);
          const fwd = new THREE.Vector3(tgt.x - cam.x, 0, tgt.z - cam.z);
          const span = fwd.length();
          if (t.solid.distanceToPoint(new THREE.Vector3(cam.x, 0, cam.z)) < 8 || (span > 1 && to.dot(fwd) / span > -4 && to.length() < span * 0.62)) show = false;
        }
      }
      if (t.g.visible !== show) {
        t.g.visible = show;
        this.dirty = true;
      }
      if (t.flat.visible !== ground) {
        t.flat.visible = ground;
        this.dirty = true;
      }
    }
  }

  /**
   * 影の範囲を街並みまで広げるか。高い視点（鳥瞰）で街並みが出ているときだけ広げる:
   * 目の高さの外観・内観では、建物のまわりだけを細かい影で描く（塀の格子・窓の見込みの影を鈍らせない）
   */
  private shadowWide = false;
  private syncShadowWide() {
    const wide = this.townVisible && this.town.length > 0 && !this.cut && this.camera.position.y > 7 && !this.cameraInside();
    if (wide === this.shadowWide) return;
    this.shadowWide = wide;
    this.fitShadow(undefined, false);
  }

  /**
   * 街並みの区画のうち、影の範囲に丸ごと入るものだけが影を落とす。
   * 範囲からはみ出す家に影を落とさせると、影が途中で切れて、何もない地面に三角形の影が浮く
   */
  private updateTownCasters() {
    if (!this.town.length) return;
    const c = this.sun.target.position;
    const r = this.sun.shadow.camera.right - 1;
    const sp = new THREE.Sphere();
    for (const t of this.town) {
      t.box.getBoundingSphere(sp);
      const cast = this.shadowWide && Math.hypot(sp.center.x - c.x, sp.center.z - c.z) + sp.radius < r;
      if (cast === t.cast) continue;
      t.cast = cast;
      t.g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) o.castShadow = cast;
      });
      this.dirty = true;
    }
  }
  /** 図面から建物が立ち上がる演出: 地面から屋根まで水平の切断面を持ち上げながら、カメラをゆっくり回し込む */
  playReveal(dur = 2600) {
    if (!this.state || this.cut) return;
    // GPU の無い機械では、立ち上がる途中の絵のためだけにプログラムをもう 1 組組み立てることになり、演出が見えないまま固まる
    if (this.softwareGL && !shaderGateOff()) return;
    const token = ++this.revealToken;
    const topY = Math.max(this.state.roof.maxY, this.state.meta.topY) + 0.6;
    const view = this.currentView();
    const up = new THREE.Vector3(0, 1, 0);
    const d = view.pos.clone().sub(view.target).applyAxisAngle(up, -0.32).multiplyScalar(1.08);
    const from: CameraView = { ...view, pos: view.target.clone().add(d).add(new THREE.Vector3(0, 0.9, 0)) };
    this.applyView(from);
    this.flyTo(view, dur + 900);
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), -0.4);
    const t0 = performance.now();
    const step = () => {
      if (token !== this.revealToken) return;
      const t = Math.min(1, (performance.now() - t0) / dur);
      const k = 1 - Math.pow(1 - t, 3);
      plane.constant = -0.4 + (topY + 0.4) * k;
      this.renderer.clippingPlanes = [plane];
      // 切断面は影の地図には効かない（three.js は影を描くとき、全体の切断面を外す）ので、影は描き直さない
      this._dirty = true;
      if (t < 1) requestAnimationFrame(step);
      else {
        this.renderer.clippingPlanes = [];
        this._dirty = true;
      }
    };
    requestAnimationFrame(step);
  }

  /** シネマ用のゆっくりした回り込み（rad/s。0 で停止） */
  private drift = 0;
  setDrift(radPerSec: number) {
    this.drift = radPerSec;
    if (radPerSec) this.dirty = true;
  }

  // ------------------------------------------------------------------
  // 白模型の線（稜線を細い線で重ねる）
  // ------------------------------------------------------------------
  private edgeLines: THREE.LineSegments[] = [];
  private edgeLinesFor(group: THREE.Group): THREE.LineSegments | null {
    const pos: number[] = [];
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry) return;
      const key = (m.userData.matKey as string | undefined) ?? '';
      if (!key || key.startsWith('ext.glass') || key.startsWith('f.') || key === 'cut.north' || key.startsWith('int.ceiling')) return;
      let p: THREE.Object3D | null = m.parent;
      let skip = false;
      while (p && p !== group) {
        if (/^(door|cutdoor):/.test(p.name) || p.userData.roomLabel) skip = true;
        p = p.parent;
      }
      if (skip) return;
      const eg = new THREE.EdgesGeometry(m.geometry, 24);
      const a = eg.getAttribute('position');
      const v = new THREE.Vector3();
      for (let i = 0; i < a.count; i++) {
        v.fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld);
        pos.push(v.x, v.y, v.z);
      }
      eg.dispose();
    });
    if (!pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.LineBasicMaterial({ color: '#34322f', transparent: true, opacity: 0.55, depthWrite: false });
    const ls = new THREE.LineSegments(geo, mat);
    ls.name = 'edges';
    ls.renderOrder = 3;
    ls.userData.edges = true;
    return ls;
  }

  private rebuildEdges(groups: THREE.Group[]) {
    for (const g of groups) {
      for (const old of this.edgeLines.filter((e) => e.parent === g)) {
        g.remove(old);
        old.geometry.dispose();
        (old.material as THREE.Material).dispose();
      }
      this.edgeLines = this.edgeLines.filter((e) => e.parent !== null && e.parent !== g);
      const ls = this.edgeLinesFor(g);
      if (ls) {
        ls.visible = !!this.design.clay;
        g.add(ls);
        this.edgeLines.push(ls);
      }
    }
  }

  private applyEdgeVisibility() {
    for (const e of this.edgeLines) e.visible = !!this.design.clay;
    this.dirty = true;
  }

  getSkyTexture(sunDisk: boolean) {
    return makeSkyTexture({ sunDir: this.sunDir, mode: this.design.timeOfDay, sunDisk, width: 1024 });
  }

  /** 検証用: 画面上の点（0〜1）にある面の材料キーと座標 */
  debugPick(nx: number, ny: number): { key: string; point: number[] } | null {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(nx * 2 - 1, 1 - ny * 2), this.camera);
    const hits = rc.intersectObjects([this.groups.building, this.groups.roof, this.groups.furniture, this.groups.landscape], true);
    const h = hits.find((x) => (x.object as THREE.Mesh).visible);
    if (!h) return null;
    const m = (h.object as THREE.Mesh).material as THREE.Material;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : null;
    return { key: m.name || h.object.name, point: h.point.toArray().map((v) => Math.round(v * 1000)), n: n ? n.toArray().map((v) => Math.round(v * 10) / 10) : null } as never;
  }

  /** 室内照明（夕景・夜景は点光源＋外部の照明、昼は弱い補助光で室内の暗さを緩和） */
  updateInteriorLights() {
    this.probeDirty = true;
    clearGroup(this.groups.lights);
    this.lampSets = null;
    if (!this.state) return;
    const { inner, outer, extra } = this.makeLamps();
    this.groups.lights.add(...extra, inner, outer);
    this.lampSets = { inner, outer };
    this.syncDayLights();
    this.dirty = true;
  }

  /** いまの時間帯の灯りを作る（場面にはまだ足さない） */
  private makeLamps(): { inner: THREE.Group; outer: THREE.Group; extra: THREE.Object3D[] } {
    const state = this.state!;
    const extra: THREE.Object3D[] = [];
    const tod = this.design.timeOfDay;
    const night = tod === 'night' || tod === 'evening';
    const kelvin = interiorFor(this.design).lightKelvin;
    const dim = tod === 'evening' ? 0.75 : 1;
    // 室内の灯りは 2 組: 室内から見るとき（inner）と、外から見るとき（outer）。カメラの位置で切り替える（applyLightsVisibility）
    const inner = new THREE.Group();
    inner.name = 'lamps-inside';
    const outer = new THREE.Group();
    outer.name = 'lamps-outside';
    if (night) {
      // ---- 室内から: 天井の器具は下向きの光。床・家具と、壁の下の方を照らし、天井には直接当てない
      // （以前は天井のすぐ下に置いた全方向の光で、天井に白い光の塊ができ、壁も天井も同じ明るさだった）。
      // 色は、写真の白の基準（materials.ts の LAMP_WB）で見た色: 電球色をそのまま出すと、夜の室内が一面の橙になる
      const col = lampTint(kelvin);
      const down = (pos: THREE.Vector3, k: number) => {
        const sp = new THREE.SpotLight(col, this.look.lampSpot * dim * k, 9, 1.22, 1, 1.5);
        sp.position.set(pos.x, pos.y - 0.04, pos.z);
        sp.target.position.set(pos.x, pos.y - 3, pos.z);
        inner.add(sp, sp.target);
      };
      // ダウンライトの家は、見えている器具のまとまり（3 灯一列・1 灯）の位置から。光のだまりが器具の真下にできる
      const downlights = state.meta.downlights;
      const litRooms = new Set(downlights.map((d) => d.roomId));
      for (const d of downlights) down(d.pos, d.lamps >= 3 ? 1 : d.lamps === 2 ? 0.8 : 0.6);
      // ---- 外から: 天井のすぐ下の全方向の光（今までどおり）。窓越しに天井と壁が電球色に灯って見える
      // （下向きの光だけにすると、外から見上げる窓は暗い天井しか写らず、夜景の「窓の灯り」が消える）
      const warm = kelvinToColor(kelvin);
      for (const l of state.lights) {
        if (l.kind === 'ceiling') {
          if (!litRooms.has(l.roomId)) down(l.pos, 1);
        } else {
          const p = new THREE.PointLight(col, (l.kind === 'pendant' ? 3 : 1.2) * dim, 7, 1.6);
          p.position.copy(l.pos);
          inner.add(p);
        }
        const q = new THREE.PointLight(warm, (l.kind === 'ceiling' ? 6 : l.kind === 'pendant' ? 3 : 1.2) * dim, 7, 1.6);
        q.position.copy(l.pos);
        if (l.kind === 'ceiling') q.position.y -= 0.3;
        outer.add(q);
      }
      // 外部の照明（ポーチ・植栽のアップライト・フットライト）
      extra.push(buildExteriorLights({ meta: state.meta, plan: state.plan, lights: [], mode: tod, skyE: 1, lampColor: warm, physical: false }));
    } else {
      // 昼の補助光（部屋ごとに 1 つ）は弱く: 部屋の真ん中の点の光は、壁も天井も同じ明るさにしてしまう。
      // 昼の明るさは窓からの光（面の光）で作る。部屋の中ほどに置いて天井・壁・床をまんべんなく照らす（間接光の近似）
      const used = new Set<string>();
      for (const l of state.lights) {
        if (l.kind !== 'ceiling' || used.has(l.roomId)) continue;
        used.add(l.roomId);
        const p = new THREE.PointLight('#fff6ea', (this.portalLights.length ? this.look.dayFill : 2.2) * (this.lowKey() ? 0.25 : 1), 7, 1.0);
        p.position.copy(l.pos);
        p.position.y -= 1.2;
        inner.add(p);
      }
    }
    return { inner, outer, extra };
  }

  // ------------------------------------------------------------------
  // カメラ
  // ------------------------------------------------------------------

  /** 自動生成の見どころカメラ */
  shots(aspect = 16 / 9): Shot[] {
    return this.shotsRun(aspect, false);
  }

  /** カットの一覧を、画面へ返しながら用意しておく（このあとの shots() はすぐ返る）。途中で alive が false になったらやめる */
  async prepareShots(aspect: number, breathe: () => Promise<void>, alive: () => boolean): Promise<void> {
    while (alive()) {
      try {
        this.shotsRun(aspect, true);
        return;
      } catch (e) {
        if (e !== SHOT_PAUSE) throw e;
      }
      await breathe();
    }
  }

  /** 途中まで進めたカット選び（光線の用意と、部屋ごとの採点の控え） */
  private shotWork: { state: SceneState; aspect: number; run: PausableRun; keyed: ReturnType<typeof keyedRay>; rayFn: ReturnType<typeof withBoxes>; interiors: Shot[] | null; ms: number } | null = null;
  private dropShotWork() {
    this.shotWork?.keyed.dispose();
    this.shotWork = null;
  }

  private startShots(s: SceneState, aspect: number): NonNullable<Viewer['shotWork']> {
    resetShotCost();
    // 家具込みの BVH でレイキャストし、室内の見通しを評価（輪切り表示中でも通常の建物で評価する）。
    // 当たった物の材質（床・壁・天井・階段・家具の種類）も返せるように、メッシュ 1 つを 1 区分として焼き込む
    // （内観のカットを「画面に何が写るか」で選ぶ: shotFrame.ts）
    const parts = [...shotRayParts(this.groups.building, 'b'), ...shotRayParts(this.groups.roof, 'b'), ...(this.design.furniture ? shotRayParts(this.groups.furniture, 'f') : [])];
    const keyed = keyedRay(parts);
    const fn = keyed.ray;
    // 観葉植物・室内の木の葉は光線に当たらない（影を落とさない薄い板）。葉の茂る範囲を箱にして、葉の中・葉のすぐ後ろから撮らないようにする
    const leafs = this.design.furniture ? leafBoxes(this.groups.furniture) : [];
    const outLeafs: FrameBox[] = [];
    // 外構の木も、枝葉が建物の範囲に掛かる分は同じ扱い（張り出した上の階の下に植わった木の枝葉が部屋の中に出ていると、葉で画面が埋まる）
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const r of s.meta.rooms)
      for (const q of r.poly) {
        x0 = Math.min(x0, q.x);
        x1 = Math.max(x1, q.x);
        z0 = Math.min(z0, q.y);
        z1 = Math.max(z1, q.y);
      }
    if (x1 > x0) outLeafs.push(...leafBoxes(this.groups.landscape, (x, z) => x > x0 - 0.3 && x < x1 + 0.3 && z > z0 - 0.3 && z < z1 + 0.3));
    const rayFn = withBoxes(withBoxes(fn, leafs, 'f:l.leafSpray'), outLeafs, 'o:l.leaf');
    return { state: s, aspect, run: new PausableRun(), keyed, rayFn, interiors: null, ms: 0 };
  }

  private shotsRun(aspect: number, pausable: boolean): Shot[] {
    if (!this.state) return [];
    const s = this.state;
    if (!this.shotCache || this.shotCache.state !== s) {
      const t0 = performance.now();
      if (this.shotWork && (this.shotWork.state !== s || this.shotWork.aspect !== aspect)) this.dropShotWork();
      this.shotWork ??= this.startShots(s, aspect);
      const w = this.shotWork;
      try {
        w.run.resume(pausable);
        w.interiors ??= interiorShots(s.model, s.meta, s.occupancy, aspect, w.rayFn, this.shotPickProbe ?? undefined, w.run);
        w.run.check();
      } catch (e) {
        w.ms += performance.now() - t0;
        if (e !== SHOT_PAUSE) this.dropShotWork();
        throw e;
      }
      const fn = w.keyed.ray;
      this.shotCache = { state: s, interiors: new Map([[aspect.toFixed(2), w.interiors]]), ext: {} };
      // 外観のカットの向きも、同じ光線で「何が写るか」を確かめて、ここで 1 回だけ決める（exteriorPick.ts）
      if (extPickOn()) {
        const wins = facadeWindows(s.model);
        const facts = exteriorFacts(s.model, s.meta, s.roof, s.site, wins, gardenSpots([this.groups.landscape, this.groups.building]), fn, this.town, eaveCorners(this.groups.roof));
        facts.roofs = roofFaces(this.groups.roof);
        // 画面の形（スマホの縦長など）で向きが変わらないように、横長の画面で決める
        const t1 = performance.now();
        exteriorShots(s.meta, s.site, s.roof, 16 / 9, s.model.northAngleDeg, wins, facts, this.shotCache.ext);
        shotCost.extMs = Math.round(performance.now() - t1);
        this.shotCache.facts = facts;
        facts.ray = undefined;
      }
      this.shotCost = { ...shotCost, ms: Math.round(w.ms + performance.now() - t0), rebuilds: (this.shotCost?.rebuilds ?? 0) + 1 };
      this.dropShotWork();
    }
    const key = aspect.toFixed(2);
    if (!this.shotCache.interiors.has(key)) {
      // 縦横比が違う場合は最も近いものを流用
      const first = [...this.shotCache.interiors.values()][0];
      this.shotCache.interiors.set(key, first);
    }
    const raw = [...exteriorShots(s.meta, s.site, s.roof, aspect, s.model.northAngleDeg, facadeWindows(s.model), this.shotCache.facts, this.shotCache.ext), ...sectionShots(s.model, s.meta, s.site.roadDir, aspect), ...this.shotCache.interiors.get(key)!];
    return this.shotRepair ? this.repairedShots(raw, aspect) : raw;
  }

  /** パースのカットの自動の直し（scene/shotRepair.ts）。false にすると、決まったカットをそのまま返す（点検で、直す前の構図を見るとき） */
  shotRepair = true;
  /** カットを直した・直せなかったときの知らせ先（設計士の画面だけがつなぐ。お客様の画面ではつながない） */
  onShotRepair: ((fresh: RepairRecord[], plan: ShotRepairPlan) => void) | null = null;
  private shotFix: { state: SceneState; key: string; plan: ShotRepairPlan } | null = null;

  /** 今の 3D で決めた、カットの直し（まだカットを作っていなければ null） */
  lastShotRepair(): ShotRepairPlan | null {
    return this.shotFix && this.shotFix.state === this.state ? this.shotFix.plan : null;
  }

  /**
   * 決まったカットを点検し、成り立たないカットを直す・外す（docs/specs/auto-repair の「パースに立ち上げるとき」）。
   * 直しは 3D を作り直したとき・設計士が直しを取り消したときにだけ決め直し、あとは同じ直しを当てる。
   * カットを使う入口（内観・パースの画面、資料の自動作成、体験リンク、撮影ページ）はどれも shots() を呼ぶので、ここ 1 か所で足りる
   */
  private repairedShots(raw: Shot[], aspect: number): Shot[] {
    const s = this.state!;
    const key = `${declinedShotKey(s.model)}#${this.design.furniture ? 1 : 0}`;
    if (!this.shotFix || this.shotFix.state !== s || this.shotFix.key !== key) {
      let plan: ShotRepairPlan = { patches: [], left: [], inspected: 0, bad: 0, ms: 0 };
      let fresh: RepairRecord[] = [];
      try {
        const probe = shotProbeOf(s, { building: this.groups.building, roof: this.groups.roof, furniture: this.design.furniture ? this.groups.furniture : undefined, landscape: this.groups.landscape });
        plan = planShotRepairs(raw, probe, aspect, (id) => isRepairDeclined(s.model, id), this.shotFix?.plan.patches);
        fresh = recordShotRepairs(s.model, plan);
      } catch (e) {
        console.warn('カットの点検・自動修正に失敗', e);
      }
      this.shotFix = { state: s, key, plan };
      if (fresh.length || plan.left.length) this.onShotRepair?.(fresh, plan);
    }
    // 切る位置をずらした断面は、ずらした先で切った部屋から題・説明文を組み直す
    return applyShotPatches(raw, this.shotFix.plan.patches).map((x) => (x.kind === 'section' && raw.find((r) => r.id === x.id)?.section?.d !== x.section?.d ? retitleSection(s.model, x) : x));
  }

  /** ショットを適用（時間帯・パース用の太陽も切り替え） */
  applyShot(shot: Shot, animate = false) {
    const tod = shot.timeOfDay ?? this.design.timeOfDay;
    if (tod !== this.design.timeOfDay) this.setDesign({ ...this.design, timeOfDay: tod });
    // 焼いた光があるときは、構図ごとの太陽ではなく、焼いた日時の太陽のまま（影と焼いた光の向きをそろえる）
    if (shot.sunDir) this.setSunDirection(this.light.sunFor(shot.sunDir));
    this.setCut(shot.cutaway != null ? { level: shot.cutaway } : shot.section ? { section: shot.section } : null);
    this.setPlanLook(!!shot.plan);
    // 縦位置のカット（3:4 の縦の画角）: 横長の画面では、横の画角を保って縦の画角を狭める（広角でゆがんだ絵にしない）。
    // 書き出すとき（capture）は、書き出す縦横比でもう一度合わせる
    const view = shot.portrait ? { ...shot.view, fov: portraitFov(shot.view.fov, this.camera.aspect) } : shot.view;
    if (animate) this.flyTo(view);
    else this.applyView(view);
    this.portraitShot = shot.portrait ? { fov: shot.view.fov, pos: shot.view.pos.clone() } : null;
  }
  /** いま当てている縦位置のカット（書き出すときに画角を合わせる）。カメラが動いたら無効 */
  private portraitShot: { fov: number; pos: THREE.Vector3 } | null = null;

  currentView(): CameraView {
    return { pos: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov, architectural: this.camera.shiftY !== 0 };
  }

  applyView(v: CameraView) {
    if (this.doorAuto.size) this.closeAutoDoors(true);
    this.clearBob(false);
    // 構図を当てるときは、その構図の画角が正（目線モードの画角の切り替え途中でも、書き出す絵の画角を動かさない）
    if (!this.anim) this.fovTo = null;
    this.camera.fov = v.fov;
    if (v.architectural) {
      // 水平視線 + シフト
      const dir = v.target.clone().sub(v.pos);
      const horiz = Math.hypot(dir.x, dir.z);
      const tan = dir.y / Math.max(0.001, horiz);
      const halfTan = Math.tan((v.fov * Math.PI) / 360);
      this.camera.shiftY = Math.max(-0.9, Math.min(0.9, tan / halfTan));
      this.camera.position.copy(v.pos);
      const flatTarget = v.target.clone();
      flatTarget.y = v.pos.y;
      this.controls.target.copy(flatTarget);
      this.camera.lookAt(flatTarget);
    } else {
      this.camera.shiftY = 0;
      this.camera.position.copy(v.pos);
      this.controls.target.copy(v.target);
      this.camera.lookAt(v.target);
    }
    this.camera.updateProjectionMatrix();
    if (this.navMode === 'walk') this.syncWalkTarget();
    this.camMoved();
  }

  flyTo(v: CameraView, dur = 900) {
    const from = this.currentView();
    if (this.camera.shiftY !== 0) {
      // シフト状態から補間するため、見かけの注視点を復元
      from.target = from.pos.clone().add(new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).multiplyScalar(10));
      from.target.y += this.camera.shiftY * Math.tan((this.camera.fov * Math.PI) / 360) * 10;
    }
    this.anim = { from, to: v, t0: performance.now(), dur };
    this.guide.release();
    this.camMoved();
  }

  /** 輪切り表示中の階（null = 通常表示・断面表示） */
  cutawayLevel(): number | null {
    return this.cut && 'level' in this.cut ? this.cut.level : null;
  }

  /** 現在の切断（輪切り／断面）。null = 通常表示 */
  currentCut(): CutSpec | null {
    return this.cut;
  }

  /** 輪切り模型の部屋名タグの表示／非表示 */
  setRoomLabels(on: boolean) {
    this.roomLabels = on;
    this.groups.cut.traverse((o) => {
      // 方位の印の N は札ではない（札を消しても、印と一緒に残す。N だけ消えると、灰色の円盤だけが残って何の印か分からない）
      if (o.userData.roomLabel && !o.userData.northTag) o.visible = o.userData.note ? this.noteShown(o) : on;
    });
    this.declutterLabels();
    this.dirty = true;
  }

  /**
   * 社内向けの札（読み取りが足した注記・設計の作業メモ）を出すか。既定は出す（補った場所に設計士が気づけるように）。
   * お客様に見せる場面（シネマ・点検用の撮影）では false にする。設計士が図面に書いた見せ場のメモの札は残る
   */
  setStaffNotes(on: boolean) {
    if (this.staffNotes === on) return;
    this.staffNotes = on;
    this.setRoomLabels(this.roomLabels);
  }

  staffNotesShown() {
    return this.staffNotes;
  }

  /** メモの札を出すか（3D 間取り図では出さない。社内向けのメモは、お客様に見せる場面では出さない） */
  private noteShown(o: THREE.Object3D): boolean {
    return this.roomLabels && !this.planLook && (this.staffNotes || !o.userData.staffNote);
  }

  /** 部屋名の札が画面上で重なるときは、広い部屋の札を優先して残し、重なる札を隠す */
  private declutterLabels() {
    if (!this.roomLabels) return;
    const labels: THREE.Sprite[] = [];
    this.groups.cut.traverse((o) => {
      if (o.userData.roomLabel && !o.userData.northTag) labels.push(o as THREE.Sprite);
    });
    if (!labels.length) return;
    const W = this.renderer.domElement.clientWidth || 1;
    const Hh = this.renderer.domElement.clientHeight || 1;
    this.camera.updateMatrixWorld();
    const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
    const v = new THREE.Vector3();
    // 3D 間取り図: 文字だけの室名を、部屋に収まる大きさ・形で置く（白い札・メモの札・N の札は出さない）
    const textMode = this.planLook && labels.some((l) => l.userData.planLabel);
    if (textMode) this.layoutPlanText(labels.filter((l) => l.userData.planLabel), W, Hh);
    labels.sort((a, b) => (b.userData.labelPriority ?? 0) - (a.userData.labelPriority ?? 0));
    for (const sp of labels) {
      if (sp.userData.planLabel) {
        if (!textMode) sp.visible = false;
        continue;
      }
      if (textMode) {
        sp.visible = false;
        continue;
      }
      // 3D 間取り図（お客様に見せる絵）には設計士のメモの札を出さない。社内向けのメモは、お客様に見せる場面では出さない
      if (sp.userData.note && !this.noteShown(sp)) {
        sp.visible = false;
        continue;
      }
      v.setFromMatrixPosition(sp.matrixWorld).project(this.camera);
      if (v.z > 1) {
        sp.visible = false;
        continue;
      }
      const cx = ((v.x + 1) / 2) * W;
      const cy = ((1 - v.y) / 2) * Hh;
      // 画面固定の札の高さ（px）: scale.y は画面の高さに対する割合
      const hpx = (sp.scale.y / (2 * Math.tan((this.camera.fov * Math.PI) / 360))) * Hh + 4;
      const wpx = hpx * (sp.userData.aspect ?? 3);
      const r = { x0: cx - wpx / 2, x1: cx + wpx / 2, y0: cy - hpx / 2, y1: cy + hpx / 2 };
      const hit = placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0);
      sp.visible = !hit;
      if (!hit) placed.push(r);
    }
  }

  /** 輪切り模型の方位の印を、画面にすっぽり入る角へ置く（どの角も入らなければ出さない。縁で半分に切れた印を出さない） */
  private placeNorthMarker() {
    const nm = this.groups.cut.visible ? this.groups.cut.getObjectByName('north-marker') : undefined;
    const corners = nm?.userData.corners as THREE.Vector3[] | undefined;
    if (!nm || !corners) return;
    if (this.planFlat()) {
      nm.visible = false;
      return;
    }
    this.camera.updateMatrixWorld();
    // 建物の向こう側の角（地面の輪が建物に隠れて、N の字だけが部屋の上に浮く）には置かない
    const box = nm.userData.box as { min: THREE.Vector3; max: THREE.Vector3 } | undefined;
    const pick = pickNorthCorner(
      corners.map((c) => (box && sightBlockedByBox(this.camera.position, c, box) ? new THREE.Vector3(0, 0, 2) : c.clone().project(this.camera))),
      nm.userData.corner as number,
    );
    nm.visible = pick >= 0;
    if (pick >= 0 && pick !== nm.userData.corner) {
      nm.userData.corner = pick;
      nm.position.copy(corners[pick]);
      nm.updateMatrixWorld(true);
      this.dirty = true;
    }
  }

  /** 3D 間取り図の文字（室名＋帖数）の大きさ・形・出す出さないを、いまのカメラで決めて当てる */
  private layoutPlanText(sprites: THREE.Sprite[], W: number, Hh: number) {
    const v = new THREE.Vector3();
    const px = (p: THREE.Vector3) => {
      v.copy(p).project(this.camera);
      return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * Hh, z: v.z };
    };
    const unit = PLAN_LABEL_UNIT * Hh;
    const items: PlanLabelItem[] = [];
    const byId = new Map<string, THREE.Sprite>();
    for (const sp of sprites) {
      const c = px(sp.position);
      const span = sp.userData.span as THREE.Vector3[];
      const vars = sp.userData.variants as PlanTextVariant[];
      if (c.z > 1 || !span || !vars?.length) {
        sp.visible = false;
        continue;
      }
      const [l, r, n, s] = span.map(px);
      const id = String(items.length);
      byId.set(id, sp);
      items.push({ id, x: c.x, y: c.y, roomW: Math.hypot(r.x - l.x, r.y - l.y), roomH: Math.hypot(s.x - n.x, s.y - n.y), priority: sp.userData.labelPriority ?? 0, variants: vars.map((q) => ({ key: q.spec.key, w: q.w * unit, h: q.h * unit })) });
    }
    const k = 2 * Math.tan((this.camera.fov * Math.PI) / 360);
    for (const o of layoutPlanLabels(items)) {
      const sp = byId.get(o.id)!;
      sp.visible = o.show;
      if (!o.show) continue;
      const q = (sp.userData.variants as PlanTextVariant[]).find((x) => x.spec.key === o.key)!;
      if (!q.tex) {
        const cv = planLabelCanvas(q.spec);
        if (!cv) {
          sp.visible = false;
          continue;
        }
        q.tex = new THREE.CanvasTexture(cv);
        q.tex.colorSpace = THREE.SRGBColorSpace;
        q.tex.anisotropy = 4;
      }
      const mat = sp.material as THREE.SpriteMaterial;
      if (mat.map !== q.tex) {
        mat.map = q.tex;
        mat.needsUpdate = true;
      }
      sp.scale.set(q.w * PLAN_LABEL_UNIT * o.scale * k, q.h * PLAN_LABEL_UNIT * o.scale * k, 1);
    }
  }

  roomLabelsShown() {
    return this.roomLabels;
  }

  /** 輪切り（模型）表示: 指定階の壁を腰の高さで切る。null = 通常表示 */
  setCutaway(level: number | null) {
    this.setCut(level == null ? null : { level });
  }

  /** 断面表示: 鉛直の面で建物を切る（n の向きの側を取り除く）。null = 通常表示 */
  setSection(section: SectionSpec | null) {
    this.setCut(section ? { section } : null);
  }

  /**
   * 切断表示: 建物・屋根・扉・家具を切った状態で作り直して見せる。
   * 切り口は白い断面で閉じる（クリッピングで中身が抜けて見えることが無い）
   */
  setCut(spec: CutSpec | null) {
    const model = this.state?.model;
    const level = spec && 'level' in spec ? spec.level : null;
    const f = level != null && model ? model.floors.find((x) => x.level === level) : undefined;
    const sec = spec && 'section' in spec ? spec.section : null;
    const on = !!model && (!!f || !!sec);
    if (!on || sec) this.setPlanLook(false);
    this.cut = on ? spec : null;
    this.revealToken++;
    this.renderer.clippingPlanes = [];
    this.groups.roof.visible = !on;
    this.groups.building.visible = !on;
    this.groups.furniture.visible = !on && this.design.furniture;
    this.groups.cut.visible = on;
    // 地下階のある建物: 地面も同じ面で切り、切り口に土の色を見せる（地下の階の輪切りと断面。地下が無ければ何もしない）
    const bsm = this.state?.meta.basement;
    this.placePlanStage();
    cutGround(this.groups.landscape, this.renderer, on && bsm ? (sec ?? (f && f.level < 1 ? { y: f.elevation * MM + CUT_HEIGHT } : null)) : null, bsm, this.state?.site, (k) => this.registry.get(k));
    if (on && model) {
      const key = [JSON.stringify(spec), this.design.exteriorId, this.design.interiorId, this.design.specId, JSON.stringify(this.design.specPatch ?? null), this.design.furniture, this.design.roofOverride ?? '', this.design.roofPitch ?? '', this.design.eaves ?? ''].join('|');
      if (!this.cutBuilt || this.cutBuilt.key !== key) {
        clearGroup(this.groups.cut);
        const ext = exteriorForFacade(this.extStyle(), model);
        const resolve = (k: string) => this.registry.get(k);
        const cutY = f ? f.elevation * MM + CUT_HEIGHT : 0;
        const clip = sec ? verticalClip(sec.nx, sec.nz, sec.d) : topClip(cutY);
        const { mb, meta } = buildBuilding(model, {
          accentHints: this.furPlan?.accentHints,
          exterior: ext,
          spec: resolveSpec(this.design.specId, this.design.specPatch),
          stairBuild: stairBuildOf(this.design),
          stairStringer: stairStringerOf(this.design),
          woodTrim: woodTrimOf(this.design),
          cut: f ? { level: level!, height: CUT_HEIGHT } : undefined,
          clip: sec ? clip : undefined,
        });
        paintFacade(mb, model);
        paintWalls(mb, model);
        this.groups.cut.add(mb.build(resolve, { name: 'cut-building' }));
        // 切断面より低い屋根（下屋・ポーチ屋根）／断面では切った屋根を残す
        const cutRoof = buildRoofs(model, ext, this.design.roofOverride, this.design.roofPitch, clip);
        // 下の階の屋根（下屋）は 3D 間取り図でも残す（消すと、上の階より張り出した下の階の部屋が上から透けて見える）
        paintFacade(cutRoof.mb, model);
        paintWalls(cutRoof.mb, model);
        const cutRoofGroup = cutRoof.mb.build(resolve, { name: 'cut-roof' });
        this.groups.cut.add(cutRoofGroup);
        // 断面: 屋根の切り口に、壁・床と同じ白い帯（屋根の厚み）を張る
        if (sec) {
          const band = buildSectionRoofBand(cutRoofGroup, clip);
          if (!band.isEmpty()) this.groups.cut.add(band.build(resolve, { name: 'cut-roof-band', castShadow: false }));
        }
        this.tintPlanRoof();
        // 扉は少し開いた状態で固定（間取りのつながりが見える）
        for (const info of meta.doors) {
          const g = new THREE.Group();
          g.name = `cutdoor:${info.id}`;
          g.add(info.mb.build(resolve, { name: 'door' }));
          g.position.copy(info.origin);
          g.rotation.set(0, info.yaw0, 0);
          // 断面では切り口を合わせるため閉じたまま。輪切りでは少し開ける
          const frac = sec ? 0 : info.kind === 'swing' ? Math.max(info.cutOpen, 0.35) : info.cutOpen;
          if (info.kind === 'swing') g.rotation.y = info.yaw0 + info.openAngle * frac;
          else if (info.kind === 'roll') g.scale.y = Math.max(0.04, 1 - frac * 0.96);
          else g.position.addScaledVector(info.slideDir, info.slideDist * frac);
          this.groups.cut.add(g);
        }
        // 部屋名タグ（模型の札のように、切り口の少し上に浮かせる）
        if (f) {
          // 中庭の真上の「部屋ではない区画」（3D では外してある）には札を出さない
          for (const r of model ? roomsUnderSky(model, f.level) : f.rooms) {
            if (r.type === 'void' || r.area < 1.2) continue;
            const sp = roomLabelSprite(r);
            if (!sp) continue;
            sp.position.set(r.labelPos.x * MM, cutY + 0.22, r.labelPos.y * MM);
            if (this.planLook) sp.scale.multiplyScalar(PLAN_LABEL_SCALE);
            sp.visible = this.roomLabels;
            this.groups.cut.add(sp);
            // 3D 間取り図の文字（札ではなく文字だけ。部屋に収まる大きさ・形は declutterLabels が決める）
            const tp = planTextLabels() ? planLabelSprite(r) : null;
            if (tp) {
              const span = roomSpanAt(r.polygon, r.labelPos.x, r.labelPos.y);
              // 壁の高さの中ほどに置く（斜め上から見ると、手前の壁が床を隠すぶん、部屋の見えている所の真ん中は少し奥・少し上）
              const ty = cutY - CUT_HEIGHT * 0.5;
              tp.position.set(r.labelPos.x * MM, ty, r.labelPos.y * MM);
              tp.userData.span = [
                new THREE.Vector3(span.x0 * MM, ty, r.labelPos.y * MM),
                new THREE.Vector3(span.x1 * MM, ty, r.labelPos.y * MM),
                new THREE.Vector3(r.labelPos.x * MM, ty, span.z0 * MM),
                new THREE.Vector3(r.labelPos.x * MM, ty, span.z1 * MM),
              ];
              tp.userData.roomId = r.id;
              this.groups.cut.add(tp);
            }
          }
          // 設計士のメモ（図面の吹き出し）: 薄い生成りの札。部屋名より優先して残す
          // （読み取りが足した注記も、補った場所に気づけるように出す。お客様の画面では、渡す前に外してある。仕様の決まり文句は出さない）
          for (const n of labelNotes(f, true)) {
            const sp = tagSprite(n.text, '', 0.02, true, true);
            if (!sp) continue;
            sp.position.set(n.x * MM, cutY + 0.3, n.y * MM);
            sp.userData.labelPriority = 1e9;
            sp.userData.note = true;
            sp.userData.staffNote = noteKind(n) !== 'memo';
            if (this.planLook) sp.scale.multiplyScalar(PLAN_LABEL_SCALE);
            sp.visible = this.noteShown(sp);
            this.groups.cut.add(sp);
          }
          this.groups.cut.updateMatrixWorld(true);
          this.declutterLabels();
        }
        // 方位（真北）の印を敷地の角に置く（輪切りのみ。断面では壁越しに見えて邪魔になる）
        if (f) {
          const nm = northMarker(this.state!.meta.bbox, model.northAngleDeg, resolve);
          const bb = this.state!.meta.bbox;
          nm.userData.box = { min: new THREE.Vector3(bb.min.x, 0, bb.min.z), max: new THREE.Vector3(bb.max.x, cutY, bb.max.z) };
          this.groups.cut.add(nm);
          this.placeNorthMarker();
        }
        if (this.design.furniture) {
          setKitchenFinish(kitchenFinishOf(interiorFor(this.design).furniture.cabinet.color));
    setFurnitureVocab(interiorFor(this.design));
    this.setFurnitureSpec();
          const fur = buildFurniture(model, { cut: f ? { level: level!, y: cutY } : undefined, clip: sec ? clip : undefined, potRoom: this.furPlan?.potRoom });
          this.groups.cut.add(fur.mb.build(resolve, { name: 'cut-furniture' }));
          // 断面: 大きさの手がかりに、家具に重ならない所へ人の影絵を立てる
          if (sec) {
            const lvOf = new Map(model.floors.flatMap((fl) => fl.rooms.map((r) => [r.id, fl.level] as const)));
            const obstacles = [...fur.occupancy].flatMap(([rid, fps]) => (lvOf.has(rid) ? fps.map((fp) => ({ level: lvOf.get(rid)!, minX: fp.minX, maxX: fp.maxX, minZ: fp.minZ, maxZ: fp.maxZ, show: /counter|cabinet|fridge|screen/.test(fp.key ?? '') })) : []));
            const fig = buildSectionFigures(model, clip, obstacles);
            if (!fig.isEmpty()) this.groups.cut.add(fig.build(resolve, { name: 'cut-figures', castShadow: false }));
          }
          if (f) this.groups.cut.add(contactShadows(fur.occupancy, new Set(f.rooms.map((r) => r.id))));
          const gen = this.modelGen;
          const built = { key };
          this.cutBuilt = built;
          this.loads.track(
            placeModels(fur.models, this.groups.cut, () => gen === this.modelGen && this.cutBuilt === built).then((n) => {
              if (n) {
            this.light.refresh();
            this.dirty = true;
          }
            }),
          );
        } else {
          this.cutBuilt = { key };
          if (sec) {
            const fig = buildSectionFigures(model, clip);
            if (!fig.isEmpty()) this.groups.cut.add(fig.build(resolve, { name: 'cut-figures', castShadow: false }));
          }
        }
        this.groups.cut.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && (m.userData.matKey?.startsWith('ext.glass') || m.userData.matKey === 'f.water')) {
            m.castShadow = false;
            m.renderOrder = 2;
          }
        });
        this.rebuildEdges([this.groups.cut]);
      }
    }
    this.cullPlants();
    this.walkOcc = null;
    this.roomOcc = null;
    this.dirty = true;
  }

  /** 下書きのサムネイルを描く先（画面の外）と、画面と同じ階調・色へ直す 1 枚分の処理 */
  private thumb: { hdr: THREE.WebGLRenderTarget; out: THREE.WebGLRenderTarget; pass: OutputPass; canvas: HTMLCanvasElement } | null = null;

  /** 人が 3D を動かしている最中か（動いている間は、下書きのサムネイルを描いて邪魔をしない） */
  interacting(): boolean {
    return !!this.anim || this.navMode === 'walk' || performance.now() - this.lastMove < 600;
  }

  /**
   * 小さなサムネイル用の素早い描画（後処理なし。カメラだけを一時的に切り替える）。
   * 画面の外に描くので、画面の絵は消えず、描き直しも要らない。以前は画面の canvas を小さくして描いていたため、
   * サムネイル 1 枚ごとに「影 ＋ 後処理込みの 1 コマ」を描き直していて、パースを開いた直後の十数枚分、ボタンが押せなかった
   */
  captureQuick(view: CameraView, width: number, height: number): string {
    if (!this.thumb || this.thumb.out.width !== width || this.thumb.out.height !== height) {
      this.thumb?.hdr.dispose();
      this.thumb?.out.dispose();
      this.thumb?.pass.dispose();
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      this.thumb = {
        hdr: new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 }),
        out: new THREE.WebGLRenderTarget(width, height, { depthBuffer: false }),
        pass: new OutputPass(),
        canvas,
      };
    }
    const { hdr, out, pass, canvas } = this.thumb;
    const cam = this.camera;
    // カメラは素の値で控える（currentView → applyView では、縦線をまっすぐにするずらし量が戻らない）
    const keep = { pos: cam.position.clone(), quat: cam.quaternion.clone(), fov: cam.fov, aspect: cam.aspect, shift: cam.shiftY, target: this.controls.target.clone(), fovTo: this.fovTo };
    const flags = { dirty: this._dirty, shadow: this.shadowDirty, move: this.lastMove, hq: this.hqPending };
    const vis = [this.selGroup, this.handleGroup, this.dimGroup].map((g) => [g, g.visible] as const);
    const mark = this.renderer.getRenderTarget();
    let shadowDrawn = false;
    try {
      cam.aspect = width / height;
      this.applyView(view);
      for (const [g] of vis) g.visible = false;
      if (this.skyDome) this.skyDome.position.copy(cam.position);
      if (this.photoSky) {
        this.photoSky.dome.position.copy(cam.position);
        this.photoSky.haze.position.copy(cam.position);
      }
      shadowDrawn = this.shadowDirty;
      this.flushShadow();
      this.renderer.setRenderTarget(hdr);
      this.renderer.clear();
      this.renderer.render(this.scene, cam);
      pass.renderToScreen = false;
      pass.render(this.renderer, out, hdr, 0, false);
      const px = new Uint8Array(width * height * 4);
      this.renderer.readRenderTargetPixels(out, 0, 0, width, height, px);
      const g = canvas.getContext('2d')!;
      const img = g.createImageData(width, height);
      // 読み出しは下の行から始まるので、上下を返す
      for (let y = 0; y < height; y++) img.data.set(px.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      g.putImageData(img, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.8);
    } finally {
      this.renderer.setRenderTarget(mark);
      for (const [g, v] of vis) g.visible = v;
      cam.position.copy(keep.pos);
      cam.quaternion.copy(keep.quat);
      cam.fov = keep.fov;
      cam.aspect = keep.aspect;
      cam.shiftY = keep.shift;
      cam.updateProjectionMatrix();
      this.controls.target.copy(keep.target);
      this.fovTo = keep.fovTo;
      // カメラの場所で決まる物（街並みの出し入れ・昼の灯り・札の間引き）を、元の視点の状態に戻す
      this.camMoved();
      // 画面の絵はそのまま使える。影の地図だけは、サムネイルのために描いたなら次に画面を描くときに描き直す
      this._dirty = flags.dirty;
      this.shadowDirty = flags.shadow || shadowDrawn;
      this.lastMove = flags.move;
      this.hqPending = flags.hq;
    }
  }

  /** 書き出す 1 枚に写る鏡の、映る絵を描く（影・空の位置・部屋の映り込みを先に整えてから）。鏡が写らなければ null */
  private mirrorReflection(width: number, height: number): THREE.WebGLRenderTarget | null {
    if (!this.cameraInside() || !this.groups.furniture.visible || this.contextLost) return null;
    const occ = this.occluder();
    const rc = new THREE.Raycaster();
    const hidden = (p: THREE.Vector3): boolean => {
      if (!occ) return false;
      const d = p.clone().sub(this.camera.position);
      const len = d.length();
      rc.set(this.camera.position, d.divideScalar(len));
      const hit = occ.bvh.raycastFirst(rc.ray, THREE.DoubleSide);
      return !!hit && hit.distance < len - 0.08;
    };
    this.flushShadow();
    this.updateRoomProbe();
    if (this.photoSky) {
      this.photoSky.dome.position.copy(this.camera.position);
      this.photoSky.haze.position.copy(this.camera.position);
    }
    return beginPlanarMirror(this.renderer, this.scene, this.camera, this.groups.furniture, hidden, { w: width, h: height });
  }

  /** 指定解像度で書き出し（高品質）。asIs = 呼ぶ側がすでに大きく描いて縮める（studio.ts）ので、そのままの大きさで描く */
  async capture(width: number, height: number, mime = 'image/jpeg', q = 0.92, asIs = false): Promise<string> {
    // 後から届く椅子・素材を待ってから撮る（開いてすぐ書き出した 1 枚目に、椅子が写っていなかった）
    if (!this.loads.open) await this.assetsReady();
    const prev = { w: this.container.clientWidth, h: this.container.clientHeight, pr: this.renderer.getPixelRatio() };
    // 大きく描いて縮める（影・陰影の点々を均す。captureScale.ts）
    const scale = asIs ? 1 : captureScale(width, height, this.renderer.capabilities.maxTextureSize);
    const W = Math.round(width * scale);
    const H = Math.round(height * scale);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(W, H, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(W, H);
    this.camera.aspect = width / height;
    const fovPrev = this.camera.fov;
    const shiftPrev = this.camera.shiftY;
    if (this.portraitShot && this.portraitShot.pos.distanceTo(this.camera.position) < 0.01) {
      this.camera.fov = portraitFov(this.portraitShot.fov, width / height);
      // 縦線補正のずらし量は画角の半分の正接に反比例（applyView と同じ決め方）
      this.camera.shiftY = Math.max(-0.9, Math.min(0.9, (shiftPrev * Math.tan((fovPrev * Math.PI) / 360)) / Math.tan((this.camera.fov * Math.PI) / 360)));
    }
    this.camera.updateProjectionMatrix();
    const qPrev = this.quality;
    this.quality = 'high';
    // 選択の枠・ハンドルは撮影に写さない
    const selVis = this.selGroup.visible;
    this.selGroup.visible = false;
    this.handleGroup.visible = false;
    // 鏡が写るカットだけ、鏡に映る部屋をもう 1 回描いて貼る（planarMirror.ts。画面を動かすときは描かない）
    const mirror = this.cut ? null : this.mirrorReflection(W, H);
    try {
      this.renderFrame(true);
    } finally {
      endPlanarMirror(mirror);
    }
    let out = this.renderer.domElement;
    if (scale > 1) {
      out = document.createElement('canvas');
      out.width = width;
      out.height = height;
      const g = out.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(this.renderer.domElement, 0, 0, width, height);
    }
    const url = out.toDataURL(mime, q);
    this.selGroup.visible = selVis;
    this.handleGroup.visible = selVis;
    this.quality = qPrev;
    this.motionPR = false;
    this.camera.fov = fovPrev;
    this.camera.shiftY = shiftPrev;
    this.renderer.setPixelRatio(prev.pr);
    this.resize();
    return url;
  }

  /**
   * 360° ビュー用: pos から立方体の 6 面（画角 90°・正方形 size）を、通常の高品質の描画（陰影・トーン）で撮る。
   * 面の順と向きは panorama.ts の CUBE_FACES。6 面は途中で描画の巡回を挟まずに続けて撮る（操作のカメラに向きを戻されない）
   */
  captureCubeFaces(pos: THREE.Vector3, size: number): Uint8ClampedArray[] {
    const cam = this.camera;
    const saved = { pos: cam.position.clone(), quat: cam.quaternion.clone(), up: cam.up.clone(), fov: cam.fov, aspect: cam.aspect, shift: cam.shiftY, pr: this.renderer.getPixelRatio() };
    const qPrev = this.quality;
    const selVis = this.selGroup.visible;
    this.selGroup.visible = false;
    this.handleGroup.visible = false;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size, size, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(size, size);
    this.quality = 'high';
    cam.position.copy(pos);
    cam.fov = 90;
    cam.aspect = 1;
    cam.shiftY = 0;
    cam.updateProjectionMatrix();
    // 室内の明るさ・窓の外のかすみを、撮る位置に合わせる
    this.applyLightBalance(true);
    const tmp = document.createElement('canvas');
    tmp.width = size;
    tmp.height = size;
    const g = tmp.getContext('2d', { willReadFrequently: true })!;
    const faces: Uint8ClampedArray[] = [];
    try {
      for (const F of CUBE_FACES) {
        cam.up.set(F.u[0], F.u[1], F.u[2]);
        cam.lookAt(pos.x + F.f[0], pos.y + F.f[1], pos.z + F.f[2]);
        cam.updateMatrixWorld(true);
        this.dirty = true;
        this.renderFrame(true);
        g.clearRect(0, 0, size, size);
        g.drawImage(this.renderer.domElement, 0, 0, size, size);
        faces.push(g.getImageData(0, 0, size, size).data);
      }
    } finally {
      cam.up.copy(saved.up);
      cam.position.copy(saved.pos);
      cam.quaternion.copy(saved.quat);
      cam.fov = saved.fov;
      cam.aspect = saved.aspect;
      cam.shiftY = saved.shift;
      cam.updateProjectionMatrix();
      this.selGroup.visible = selVis;
      this.handleGroup.visible = selVis;
      this.quality = qPrev;
      this.renderer.setPixelRatio(saved.pr);
      this.resize();
      this.applyLightBalance(true);
      this.dirty = true;
    }
    return faces;
  }
}

function lerpView(a: CameraView, b: CameraView, t: number): CameraView {
  return {
    pos: a.pos.clone().lerp(b.pos, t),
    target: a.target.clone().lerp(b.target, t),
    fov: a.fov + (b.fov - a.fov) * t,
    architectural: t > 0.98 ? b.architectural : false,
  };
}

/** CAD のハンドル: 選んだ物に付く、掴んで動かす印 */
export interface Handle3D {
  id: string;
  /** rotate = 回転（丸に矢印）、size = 大きさ（四角）、end = 端を引っ張る（四角）、eave = 軒の出（矢印）、pitch = 勾配・高さ（上下の矢印）、arrow = 向き（三角） */
  kind: 'rotate' | 'size' | 'end' | 'eave' | 'pitch' | 'arrow';
  pos: THREE.Vector3;
  /** 強調（片流れの高い側など） */
  on?: boolean;
  /** ホバーの説明 */
  title?: string;
}

/** 寸法線（CAD・ウォークインホームの「選ぶと寸法が出る」）: a→b の線に端の印、中ほどに札 */
export interface DimLine3D {
  id: string;
  a: THREE.Vector3;
  b: THREE.Vector3;
  label: string;
  /** size = 物の寸法（濃い線）、gap = 壁・隣の物までの距離（青い線） */
  kind?: 'size' | 'gap';
  /** 札をクリックして数値（mm）を打てる（onDimEdit に id と値が来る） */
  editable?: boolean;
}

const handleTexCache = new Map<string, THREE.CanvasTexture>();
/** ハンドルの絵（64px のキャンバス。白地に橙の縁、種類ごとの記号） */
function handleTexture(kind: Handle3D['kind'], on: boolean): THREE.CanvasTexture {
  const key = `${kind}:${on ? 1 : 0}`;
  const hit = handleTexCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const orange = '#ff7a1a';
  g.lineWidth = 5;
  g.strokeStyle = orange;
  g.fillStyle = on ? orange : '#fff';
  const ink = on ? '#fff' : orange;
  if (kind === 'size' || kind === 'end') {
    g.fillRect(14, 14, 36, 36);
    g.strokeRect(14, 14, 36, 36);
  } else if (kind === 'arrow') {
    g.beginPath();
    g.moveTo(32, 8);
    g.lineTo(56, 52);
    g.lineTo(8, 52);
    g.closePath();
    g.fill();
    g.stroke();
  } else {
    g.beginPath();
    g.arc(32, 32, 24, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = ink;
    g.fillStyle = ink;
    g.lineWidth = 4;
    if (kind === 'rotate') {
      // 回る矢印
      g.beginPath();
      g.arc(32, 32, 12, -Math.PI * 0.2, Math.PI * 1.35);
      g.stroke();
      g.beginPath();
      g.moveTo(44, 16);
      g.lineTo(46, 30);
      g.lineTo(34, 26);
      g.closePath();
      g.fill();
    } else if (kind === 'pitch') {
      // 上下の矢印
      g.beginPath();
      g.moveTo(32, 16);
      g.lineTo(32, 48);
      g.stroke();
      g.beginPath();
      g.moveTo(32, 12);
      g.lineTo(24, 22);
      g.lineTo(40, 22);
      g.closePath();
      g.fill();
      g.beginPath();
      g.moveTo(32, 52);
      g.lineTo(24, 42);
      g.lineTo(40, 42);
      g.closePath();
      g.fill();
    } else {
      // 軒の出: 外へ向く矢印
      g.beginPath();
      g.moveTo(16, 32);
      g.lineTo(44, 32);
      g.stroke();
      g.beginPath();
      g.moveTo(50, 32);
      g.lineTo(38, 24);
      g.lineTo(38, 40);
      g.closePath();
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  handleTexCache.set(key, t);
  return t;
}

export function clearGroup(g: THREE.Group) {
  disposeParts(takeParts(g));
}

function disposeParts(list: THREE.Object3D[]) {
  for (const c of list) {
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
      // 札（Sprite）のキャンバス画像とマテリアルはその札だけのもの: 捨てないと GPU メモリに残り続ける
      const sp = o as THREE.Sprite;
      if ((sp as unknown as { isSprite?: boolean }).isSprite && o.userData.roomLabel) {
        const mat = sp.material as THREE.SpriteMaterial;
        mat.map?.dispose();
        mat.dispose();
        for (const q of (o.userData.variants as PlanTextVariant[] | undefined) ?? []) q.tex?.dispose();
      }
    });
  }
}

export function kelvinToColor(k: number): THREE.Color {
  const t = k / 100;
  let r: number;
  let g: number;
  let b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = (x: number) => Math.max(0, Math.min(255, x)) / 255;
  return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

/** 鉛直の切断面: (nx, 0, nz) の向きの側を取り除く。d = 面上の点·n（ワールド m） */
export interface SectionSpec {
  nx: number;
  nz: number;
  d: number;
}
/** 切断の指定: 輪切り（階）か断面 */
export type CutSpec = { level: number } | { section: SectionSpec };

/** 真北の印（矢印と N）。模型の脇に置く */
function northMarker(bbox: THREE.Box3, northAngleDeg: number, resolve: (k: string) => THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.name = 'north-marker';
  const na = (northAngleDeg * Math.PI) / 180;
  const nv = new THREE.Vector3(Math.sin(na), 0, -Math.cos(na));
  const pv = new THREE.Vector3(-nv.z, 0, nv.x);
  // 形は原点のまわりに作り、置く角へ group ごと動かす（Viewer.placeNorthMarker が、画面に入る角へ移す）
  const base = new THREE.Vector3(0, 0.03, 0);
  g.userData.corners = [
    new THREE.Vector3(bbox.max.x + 1.6, 0, bbox.min.z - 1.0),
    new THREE.Vector3(bbox.max.x + 1.6, 0, bbox.max.z + 1.0),
    new THREE.Vector3(bbox.min.x - 1.6, 0, bbox.max.z + 1.0),
    new THREE.Vector3(bbox.min.x - 1.6, 0, bbox.min.z - 1.0),
  ];
  g.userData.corner = 0;
  g.position.copy(g.userData.corners[0]);
  const mb = new MeshBuilder();
  const up = new THREE.Vector3(0, 1, 0);
  const tip = base.clone().addScaledVector(nv, 0.9);
  const l = base.clone().addScaledVector(nv, -0.45).addScaledVector(pv, -0.32);
  const r = base.clone().addScaledVector(nv, -0.45).addScaledVector(pv, 0.32);
  const notch = base.clone().addScaledVector(nv, -0.2);
  // 上から見て反時計回り（+y が表）
  mb.polygon('cut.north', [tip, l, notch, r], up);
  // 細いリング
  mb.cylinder('cut.north', base.clone().setY(0.02), 0.62, 0.012, 40, true);
  mb.cylinder('l.ground', base.clone().setY(0.025), 0.57, 0.012, 40, true);
  g.add(mb.build(resolve, { name: 'north', castShadow: false }));
  const sp = tagSprite('N', '', 0.55);
  if (sp) {
    sp.userData.northTag = true;
    sp.position.copy(tip).addScaledVector(nv, 0.45).setY(0.3);
    g.add(sp);
  }
  return g;
}

/** 3D 間取り図での部屋名の札の大きさ（通常の札に対する倍率） */
const PLAN_LABEL_SCALE = 0.72;
/** 3D 間取り図での壁の切り口（天端）の色 */
const PLAN_CAP_COLOR = '#3d3f44';

/** 札・文字に書く室名と帖数 */
function roomLabelText(r: Room): { name: string; sub: string } {
  const name = (r.name.replace(/[（(].*?[)）]/g, '').trim() || r.name).normalize('NFKC');
  const tatami = r.labeledTatami ?? r.area / 1.62;
  return { name, sub: tatami >= 1 ? `${tatami.toFixed(tatami >= 10 ? 0 : 1)}帖` : '' };
}

/** 3D 間取り図の文字の形 1 つ（大きさは canvas の px。絵は、使うときに作る） */
interface PlanTextVariant {
  spec: PlanLabelSpec;
  w: number;
  h: number;
  tex: THREE.CanvasTexture | null;
}

/** 3D 間取り図の室名の文字（札ではなく、白い縁取りの文字だけ）。大きさ・形・出す出さないは Viewer.layoutPlanText が決める */
function planLabelSprite(r: Room): THREE.Sprite | null {
  const { name, sub } = roomLabelText(r);
  const variants: PlanTextVariant[] = [];
  for (const spec of planLabelSpecs(name, sub)) {
    const size = measurePlanLabel(spec);
    if (size) variants.push({ spec, w: size.w, h: size.h, tex: null });
  }
  if (!variants.length) return null;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, sizeAttenuation: false }));
  sp.renderOrder = 51;
  sp.visible = false;
  sp.userData.roomLabel = true;
  sp.userData.planLabel = true;
  sp.userData.labelPriority = r.area;
  sp.userData.variants = variants;
  return sp;
}

/** 部屋名と帖数を書いた札（スプライト）。模型に置く名札のように、常にカメラを向く */
function roomLabelSprite(r: Room): THREE.Sprite | null {
  const { name, sub } = roomLabelText(r);
  const sp = tagSprite(name, sub, 0.024, true);
  if (sp) sp.userData.labelPriority = r.area;
  return sp;
}

/** 白い札に文字を書いたスプライト（高さ h [m]） */
function tagSprite(name: string, sub: string, h: number, screenFixed = false, note = false): THREE.Sprite | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  if (!g) return null;
  const S = 2;
  const font = `${note ? 400 : 500} ${(note ? 17 : 20) * S}px "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif`;
  const subFont = `400 ${14 * S}px "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif`;
  g.font = font;
  const wName = g.measureText(name).width;
  g.font = subFont;
  const wSub = sub ? g.measureText(sub).width + 10 * S : 0;
  const padX = 14 * S;
  const W = Math.ceil(wName + wSub + padX * 2);
  const H = 34 * S;
  c.width = W;
  c.height = H;
  // 白い札（角丸）と細い縁
  const rad = H / 2;
  g.beginPath();
  g.moveTo(rad, 0);
  g.lineTo(W - rad, 0);
  g.quadraticCurveTo(W, 0, W, rad);
  g.lineTo(W, H - rad);
  g.quadraticCurveTo(W, H, W - rad, H);
  g.lineTo(rad, H);
  g.quadraticCurveTo(0, H, 0, H - rad);
  g.lineTo(0, rad);
  g.quadraticCurveTo(0, 0, rad, 0);
  g.closePath();
  g.fillStyle = note ? 'rgba(255,247,226,0.96)' : 'rgba(255,255,255,0.94)';
  g.fill();
  g.lineWidth = 1 * S;
  g.strokeStyle = note ? 'rgba(140,100,40,0.35)' : 'rgba(40,40,40,0.18)';
  g.stroke();
  g.fillStyle = note ? '#4a3a1a' : '#20232a';
  g.textBaseline = 'middle';
  g.font = font;
  g.fillText(name, padX, H / 2 + 1 * S);
  if (sub) {
    g.fillStyle = '#6b6f78';
    g.font = subFont;
    g.fillText(sub, padX + wName + 10 * S, H / 2 + 2 * S);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  // screenFixed: 画面上で一定の大きさ（遠くの札が小さくなりすぎず、近くで巨大にならない）
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, sizeAttenuation: !screenFixed });
  const sp = new THREE.Sprite(mat);
  sp.scale.set((h * W) / H, h, 1);
  sp.userData.aspect = W / H;
  sp.renderOrder = 50;
  sp.userData.roomLabel = true;
  return sp;
}
