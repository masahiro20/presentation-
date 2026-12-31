/**
 * 実写の素材の色合わせを、画素ごとの計算ではなく、描くとき（シェーダー）に行う（スイッチ lightPhotos。docs/specs/focus-3d）。
 *
 * これまでは、テイストの色ごとに写真を 1 枚ずつ塗り直していた（100 万画素 × 色の数だけ、計算・メモリ・GPU への転送が要る）。
 * 塗り直しの式は「平均との差を弱めて、色を掛ける」＝ 掛け算と足し算だけなので、描くときに同じ式を掛ければ、写真は 1 枚で済み、
 * 縮めたまま GPU に置ける形式（KTX2）も使える（縮めた写真は、画素を取り出して塗り直せない）。
 */
import * as THREE from 'three';

/** 色 = 写真 × gain ＋ bias（線形の明るさ）、粗さ = 写真 × rough[1] ＋ rough[0]。いずれも 0〜1 に収める */
export interface PhotoTone {
  gain: [number, number, number];
  bias: [number, number, number];
  rough: [number, number];
}

/** photoTextures.ts の photoToneTable と同じ式を、掛ける数と足す数に直したもの */
export function photoTone(mean: readonly [number, number, number], target: readonly [number, number, number], detail: number, meanRough: number, roughDetail: number): PhotoTone {
  const k = mean.map((m, i) => target[i] / Math.max(1e-4, m));
  return {
    gain: k.map((v) => v * detail) as PhotoTone['gain'],
    bias: k.map((v, i) => v * mean[i] * (1 - detail)) as PhotoTone['bias'],
    rough: [meanRough * (1 - roughDetail), roughDetail],
  };
}

const PARS = /* glsl */ `
uniform vec3 phGain;
uniform vec3 phBias;
uniform vec2 phRough;
vec4 phTone( vec4 c ) { return vec4( clamp( c.rgb * phGain + phBias, 0.0, 1.0 ), c.a ); }
`;
/** 色の絵を読む所（groundMix.ts が、くり返しを消す読み方に差し替える） */
export const PHOTO_MAP = /* glsl */ `#ifdef USE_MAP
  diffuseColor *= phTone( texture2D( map, vMapUv ) );
#endif`;
const PHOTO_ROUGH = /* glsl */ `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  roughnessFactor *= clamp( texture2D( roughnessMap, vRoughnessMapUv ).g * phRough.y + phRough.x, 0.0, 1.0 );
#endif`;

interface Uniforms {
  phGain: { value: THREE.Vector3 };
  phBias: { value: THREE.Vector3 };
  phRough: { value: THREE.Vector2 };
}
const uniformsOf = new WeakMap<THREE.Material, Uniforms>();

function setTone(u: Uniforms, t: PhotoTone | null): void {
  u.phGain.value.set(...(t?.gain ?? [1, 1, 1]));
  u.phBias.value.set(...(t?.bias ?? [0, 0, 0]));
  u.phRough.value.set(...(t?.rough ?? [0, 1]));
}

/** 材料に色合わせを付ける。ほかの足し込み（groundMix・roomProbe）より先に付けること。写し（clone）にも付いて行く */
export function applyPhotoTone<T extends THREE.MeshStandardMaterial>(m: T, tone: PhotoTone): T {
  const u: Uniforms = { phGain: { value: new THREE.Vector3() }, phBias: { value: new THREE.Vector3() }, phRough: { value: new THREE.Vector2() } };
  setTone(u, tone);
  uniformsOf.set(m, u);
  m.userData.photoTone = tone;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>' + PARS)
      .replace('#include <map_fragment>', PHOTO_MAP)
      .replace('#include <roughnessmap_fragment>', PHOTO_ROUGH);
  };
  m.customProgramCacheKey = () => 'photoTone';
  // three.js の clone は、シェーダーの足し込みを写さない（色合わせの無い写真の色で出てしまう）
  const plain = m.clone;
  m.clone = function (this: T) {
    const c = plain.call(this) as T;
    // 上に重ねた足し込みの印は、写しでは消す（付いていないのに「付いている」ことになる）
    delete c.userData.groundMix;
    delete c.userData.thinLine;
    delete c.userData.roomProbe;
    return applyPhotoTone(c, tone);
  } as typeof m.clone;
  return m;
}

/** 書き出し（AR・glTF・光の計算）の間だけ、色合わせを切る／戻す */
export function toneOff(m: THREE.Material): void {
  const u = uniformsOf.get(m);
  if (u) setTone(u, null);
}
export function toneOn(m: THREE.Material): void {
  const u = uniformsOf.get(m);
  if (u) setTone(u, m.userData.photoTone as PhotoTone);
}
