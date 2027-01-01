/**
 * 焼いた光を材料へ渡す値と、シェーダーの部品（使う所は src/scene/roomProbe.ts。読み込みは bakedLight.ts）
 */
import * as THREE from 'three';
import type { LightPack } from './bakedLight';

const dummy2 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
const dummy3 = new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1);
dummy2.needsUpdate = dummy3.needsUpdate = true;

/** 全部の材料で共有する値 */
export const bakedUniforms = {
  bakeOn: { value: 0 },
  bakeMap: { value: dummy2 as THREE.Texture },
  /** 画像の値を持ち上げて書いた分を、割り戻す倍率 */
  bakeScale: { value: 1 },
  bakeVol: { value: dummy3 as THREE.Data3DTexture },
  bakeMin: { value: new THREE.Vector3() },
  bakeStep: { value: 0.5 },
  bakeN: { value: new THREE.Vector3(1, 1, 1) },
  /** 部屋の露出の倍率（焼いた光に掛ける） */
  bakeGain: { value: new THREE.Vector3(1, 1, 1) },
  /** 窓ガラスを通った日差しの割合（室内の材料に当たる直射に掛ける） */
  bakeGlass: { value: new THREE.Vector3(1, 1, 1) },
};

export function useLight(p: LightPack | null) {
  const u = bakedUniforms;
  u.bakeOn.value = p ? 1 : 0;
  u.bakeMap.value = p?.map ?? dummy2;
  u.bakeScale.value = 1 / (p?.lift ?? 1);
  u.bakeVol.value = p?.volume ?? dummy3;
  if (!p) return;
  u.bakeMin.value.fromArray(p.grid.min);
  u.bakeStep.value = p.grid.step;
  u.bakeN.value.fromArray(p.grid.n);
  u.bakeGain.value.setScalar(1);
  u.bakeGlass.value.setScalar(p.conditions.glass);
}

export const BAKED_VERTEX_PARS = /* glsl */ `
attribute vec3 bakeUv;
varying vec3 vBakeUv;
`;

export const BAKED_PARS = /* glsl */ `
uniform float bakeOn;
uniform sampler2D bakeMap;
uniform float bakeScale;
uniform mediump sampler3D bakeVol;
uniform vec3 bakeMin;
uniform float bakeStep;
uniform vec3 bakeN;
uniform vec3 bakeGlass;
uniform vec3 bakeGain;
varying vec3 vBakeUv;
bool bakeInside( vec3 p ) {
	vec3 q = ( p - bakeMin ) / bakeStep;
	return all( greaterThan( q, vec3( -0.6 ) ) ) && all( lessThan( q, bakeN - 0.4 ) );
}
// 部屋の中の「光の点」から、面の向き n が受ける光（÷円周率）
vec3 bakeAt( vec3 p, vec3 n ) {
	vec3 q = clamp( ( p + n * 0.2 - bakeMin ) / bakeStep, vec3( 0.0 ), bakeN - 1.0 ) + 0.5;
	vec3 c = vec3( q.xy / bakeN.xy, 0.0 ), w = n * n;
	float dz = 6.0 * bakeN.z;
	return texture( bakeVol, vec3( c.xy, ( q.z + bakeN.z * ( n.x < 0.0 ? 1.0 : 0.0 ) ) / dz ) ).rgb * w.x
		+ texture( bakeVol, vec3( c.xy, ( q.z + bakeN.z * ( n.y < 0.0 ? 3.0 : 2.0 ) ) / dz ) ).rgb * w.y
		+ texture( bakeVol, vec3( c.xy, ( q.z + bakeN.z * ( n.z < 0.0 ? 5.0 : 4.0 ) ) / dz ) ).rgb * w.z;
}
`;

/**
 * 焼いた光の階調: AgX に、中間の明暗と彩度を少し足したもの。AgX は中間の明暗がおとなしく、そのままだと黒い建具やキッチンが灰色に浮く。
 * three.js の「自分で決める階調」（CustomToneMapping）に入れるので、動かしている間の軽い絵と、止まった絵で、調子が変わらない
 */
const AGX_LOOK = { contrast: 0.5, saturation: 1.15 };
export function installAgxLook() {
  const from = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  const c = THREE.ShaderChunk as Record<string, string>;
  if (!c.tonemapping_pars_fragment.includes(from)) return;
  c.tonemapping_pars_fragment = c.tonemapping_pars_fragment.replace(
    from,
    /* glsl */ `vec3 CustomToneMapping( vec3 color ) {
	vec3 c = pow( clamp( AgXToneMapping( color ), 0.0, 1.0 ), vec3( 1.0 / 2.2 ) );
	c = mix( c, c * c * ( 3.0 - 2.0 * c ), ${AGX_LOOK.contrast.toFixed(3)} );
	c = mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, ${AGX_LOOK.saturation.toFixed(3)} );
	return pow( clamp( c, 0.0, 1.0 ), vec3( 2.2 ) );
}`,
  );
}
