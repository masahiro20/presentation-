/**
 * 部屋の映り込み（室内の反射）。
 *
 * 室内の視点では、環境光に「無地の暖かいグラデーション」を使っている（空の青が壁にかぶらないように）。
 * そのままだと、床の艶・石の天板・ガラス・金物に映るのも無地のグラデーションで、窓も照明も映らない = 平板に見える。
 *
 * ここでは、いまカメラのいる部屋の中心から 6 方向を撮った絵（キューブマップ）を作り、その部屋の中の面の「反射」にだけ使う。
 *  - 拡散光（面の明るさ）は今までどおり（無地の環境光＋太陽・空・照り返しの光）。変えるのは映り込みだけ
 *  - 部屋を箱とみなして、映る位置を合わせる（箱投影）。合わせないと、床に映る窓が実際の窓の位置からずれる
 *  - 部屋の箱の外の面（ほかの部屋・屋外）は今までどおり
 *
 * 素材側は onBeforeCompile で three.js の標準シェーダーに数行を足す（patchRoomProbe）。
 * 値（絵・箱の位置）は全素材で共有し、viewer が部屋を移るたびに差し替える。
 */
import * as THREE from 'three';
import { focusOn } from '../core/focusSwitches';
import { BAKED_PARS, BAKED_VERTEX_PARS, bakedUniforms } from '../light/bakedShader';

export const roomProbeUniforms = {
  roomProbeMap: { value: null as THREE.Texture | null },
  /** 1 = 映り込みを使う */
  roomProbeOn: { value: 0 },
  /** 撮った位置 */
  roomProbePos: { value: new THREE.Vector3() },
  /** 部屋の箱 */
  roomProbeMin: { value: new THREE.Vector3() },
  roomProbeMax: { value: new THREE.Vector3() },
  /** 映り込みの強さ（撮った絵の明るさに掛ける） */
  roomProbeGain: { value: 1 },
  /**
   * 室内の素材（内装・家具）が受ける拡散光（空の光・照り返し・環境光）の倍率。1 = そのまま。
   * 陰影のテイスト（濃い壁の内装）の昼の室内で下げる: 空の光は全体に掛かる光なので、光そのものを絞ると窓の外まで暗くなる。
   * 室内の素材の側で絞れば、窓の外は明るいまま、室内だけが暗く沈む（明るさは、窓からの面の光と日差しで作る）
   */
  roomIndirect: { value: 1 },
};

const PARS = /* glsl */ `
#ifdef ROOM_PROBE
	uniform sampler2D roomProbeMap;
	uniform float roomProbeOn;
	uniform vec3 roomProbePos;
	uniform vec3 roomProbeMin;
	uniform vec3 roomProbeMax;
	uniform float roomProbeGain;
	uniform float roomIndirect;
	varying vec3 vRoomProbeWP;
	bool roomProbeHit = false;
	// 部屋の箱の中の面なら、反射の向きを箱の壁まで伸ばし、撮った位置から見た向きに直して絵を引く
	vec3 roomProbeRadiance( vec3 fallback, vec3 reflectVec, float roughness ) {
		if ( roomProbeOn < 0.5 ) return fallback;
		vec3 p = vRoomProbeWP;
		vec3 inside = step( roomProbeMin - 0.3, p ) * step( p, roomProbeMax + 0.3 );
		if ( inside.x * inside.y * inside.z < 0.5 ) return fallback;
		vec3 d = normalize( reflectVec );
		d = mix( d, vec3( 1e-4 ), vec3( lessThan( abs( d ), vec3( 1e-4 ) ) ) );
		vec3 tMax = ( roomProbeMax - p ) / d;
		vec3 tMin = ( roomProbeMin - p ) / d;
		vec3 t = vec3( d.x > 0.0 ? tMax.x : tMin.x, d.y > 0.0 ? tMax.y : tMin.y, d.z > 0.0 ? tMax.z : tMin.z );
		float k = max( min( min( t.x, t.y ), t.z ), 0.0 );
		vec3 dir = p + d * k - roomProbePos;
		roomProbeHit = true;
		return textureCubeUV( roomProbeMap, dir, roughness ).rgb * roomProbeGain;
	}
#endif
`;

// getIBLRadiance（反射の明るさを環境マップから引く関数）の最後の 2 行。空行の有無は three.js の配布形で違うので、空白は問わない
const RADIANCE_FROM = /vec4 envMapColor = textureCubeUV\( envMap, envMapRotation \* reflectVec, roughness \);\s*return envMapColor\.rgb \* envMapIntensity;/;
const RADIANCE_TO = /* glsl */ `vec4 envMapColor = textureCubeUV( envMap, envMapRotation * reflectVec, roughness );

			#ifdef ROOM_PROBE
				return roomProbeRadiance( envMapColor.rgb * envMapIntensity, reflectVec, roughness );
			#else
				return envMapColor.rgb * envMapIntensity;
			#endif`;

/**
 * 焼いた光（スイッチ bakedLight）: 光の画像のある面と、部屋の中の家具・小さい部材は、拡散光を焼いた光に置き換える（足さない）。
 * 映り込みは、いまいる部屋なら上の「部屋の映り込み」、ほかの部屋なら焼いた光の明るさで代える（空の明るさが映って、暗い廊下が光るのを防ぐ）。
 * 凹凸のある面は、光の点の「向きによる違い」で、絵に陰影を付ける（光の画像だけだと、塗り壁や木の床が平らに見える）
 */
const BAKED_LIGHTS = /* glsl */ `#if defined( ROOM_PROBE ) && defined( BAKED_LIGHT ) && defined( RE_IndirectDiffuse )
	if ( bakeOn > 0.5 ) {
		bool lit = vBakeUv.z > 0.5;
		#ifdef ROOM_INDIRECT
			bool inRoom = lit || bakeInside( vRoomProbeWP );
		#else
			bool inRoom = lit;
		#endif
		if ( inRoom ) {
			vec3 wn = inverseTransformDirection( normal, viewMatrix );
			vec3 B;
			if ( lit ) {
				B = texture2D( bakeMap, vBakeUv.xy ).rgb * bakeScale;
				#ifdef USE_NORMALMAP_TANGENTSPACE
					vec3 gn = inverseTransformDirection( nonPerturbedNormal, viewMatrix );
					vec3 a = bakeAt( vRoomProbeWP, wn ), b = bakeAt( vRoomProbeWP, gn );
					B *= clamp( dot( a, vec3( 0.333 ) ) / max( dot( b, vec3( 0.333 ) ), 1e-5 ), 0.6, 1.5 );
				#endif
			} else B = bakeAt( vRoomProbeWP, wn );
			B *= bakeGain;
			irradiance = B * PI;
			#ifdef USE_ENVMAP
				iblIrradiance = vec3( 0.0 );
			#endif
			#ifdef RE_IndirectSpecular
				if ( ! roomProbeHit ) {
					radiance = B;
					#ifdef USE_CLEARCOAT
						clearcoatRadiance = B;
					#endif
				}
			#endif
			#ifdef ROOM_INDIRECT
				reflectedLight.directDiffuse *= bakeGlass;
				reflectedLight.directSpecular *= bakeGlass;
			#endif
		}
	}
	#endif
	`;

/**
 * 決めの 1 枚（スイッチ heroShot）: 面の色・粗さ・向き・距離を、いつもの材料の計算のまま取り出す（src/light/shotPasses.ts）。
 * 割付を計算する素材（heroMaterials）も、写真を貼る素材も、画面で見ている模様がそのまま Blender に渡る
 */
export const shotUniforms = { shotPass: { value: 0 } };
const SHOT = /* glsl */ `if ( shotPass > 0 ) {
		vec3 shotN = ( inverseTransformDirection( normal, viewMatrix ) * 0.5 + 0.5 ) * 255.0;
		if ( shotPass == 1 ) gl_FragColor = vec4( pow( clamp( diffuseColor.rgb, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) ), 1.0 );
		else if ( shotPass == 2 ) gl_FragColor = vec4( roughnessFactor, metalnessFactor, 0.0, 1.0 );
		else if ( shotPass == 3 ) gl_FragColor = vec4( floor( shotN ) / 255.0, 1.0 );
		else if ( shotPass == 4 ) gl_FragColor = vec4( fract( shotN ), 1.0 );
		else {
			float d = clamp( length( vViewPosition ) / 256.0, 0.0, 0.99999 );
			vec3 e = fract( d * vec3( 1.0, 255.0, 65025.0 ) );
			gl_FragColor = vec4( e.x - e.y / 255.0, e.y - e.z / 255.0, e.z, 1.0 );
		}
		return;
	}
	`;

let warned = false;

/**
 * 標準・物理マテリアルに、部屋の映り込みを足す（何度呼んでも 1 回だけ）。
 * indoor = true: 室内の素材（内装・家具）。拡散光の倍率（roomIndirect）が掛かる
 */
export function patchRoomProbe<T extends THREE.Material>(mat: T, indoor = false): T {
  const m = mat as unknown as THREE.MeshStandardMaterial;
  if (!m.isMeshStandardMaterial) return mat;
  if (indoor && !(m.defines && 'ROOM_INDIRECT' in m.defines)) {
    m.defines = { ...(m.defines ?? {}), ROOM_INDIRECT: '' };
    m.needsUpdate = true;
  }
  if (m.userData.roomProbe) return mat;
  m.userData.roomProbe = true;
  const baked = focusOn('bakedLight');
  const shot = focusOn('heroShot');
  m.defines = { ...(m.defines ?? {}), ROOM_PROBE: '', ...(baked ? { BAKED_LIGHT: '' } : {}) };
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (shader, renderer) => {
    prev?.call(m, shader, renderer);
    const chunk = THREE.ShaderChunk.envmap_physical_pars_fragment;
    if (!RADIANCE_FROM.test(chunk) || !shader.fragmentShader.includes('#include <envmap_physical_pars_fragment>') || !shader.vertexShader.includes('#include <project_vertex>')) {
      // three.js の版が変わってシェーダーの形が違うときは、映り込みなしで今までどおり描く
      if (!warned) console.warn('部屋の映り込み: シェーダーの形が想定と違うため無効にしました');
      warned = true;
      delete (m.defines as Record<string, unknown>).ROOM_PROBE;
      return;
    }
    Object.assign(shader.uniforms, roomProbeUniforms);
    if (baked) {
      Object.assign(shader.uniforms, bakedUniforms);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>${BAKED_VERTEX_PARS}`).replace('#include <project_vertex>', '#include <project_vertex>\n\tvBakeUv = bakeUv;');
    }
    if (shot) {
      Object.assign(shader.uniforms, shotUniforms);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform int shotPass;').replace('#include <opaque_fragment>', `${SHOT}#include <opaque_fragment>`);
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n#ifdef ROOM_PROBE\n\tvarying vec3 vRoomProbeWP;\n#endif')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>
	#ifdef ROOM_PROBE
		vec4 roomProbeW = vec4( transformed, 1.0 );
		#ifdef USE_BATCHING
			roomProbeW = batchingMatrix * roomProbeW;
		#endif
		#ifdef USE_INSTANCING
			roomProbeW = instanceMatrix * roomProbeW;
		#endif
		vRoomProbeWP = ( modelMatrix * roomProbeW ).xyz;
	#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <envmap_physical_pars_fragment>', PARS + (baked ? BAKED_PARS : '') + chunk.replace(RADIANCE_FROM, RADIANCE_TO))
      // 室内の素材: 拡散光（空の光・照り返し・環境光）に倍率を掛ける。面の光・日差し・照明（直接光）には掛けない
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#if defined( ROOM_PROBE ) && defined( ROOM_INDIRECT ) && defined( RE_IndirectDiffuse )
		irradiance *= roomIndirect;
		iblIrradiance *= roomIndirect;
	#endif
	${baked ? BAKED_LIGHTS : ''}#include <lights_fragment_end>`,
      );
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|roomProbe';
  m.needsUpdate = true;
  return mat;
}

/** オブジェクト以下の標準マテリアルすべてに足す（読み込んだ 3D モデルなど） */
export function patchRoomProbeIn(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m) patchRoomProbe(m);
  });
}
