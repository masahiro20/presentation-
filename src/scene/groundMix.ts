/**
 * 広い地面の「くり返し」を消す。
 *
 * 砂利・草の写真の素材は 2m 角のくり返しで、敷地のような広い面に貼ると、同じ模様が碁盤の目に並んで石畳のように見える
 * （灰色の単調な面に見える元）。形や物は足さず、同じ画像を向き・大きさを変えてもう一度読み、ゆるい斑で混ぜる。
 * 画像は増えない（読む回数だけ）。globalThis.__NO_GROUND_MIX で元のくり返し。
 */
import * as THREE from 'three';

/** くり返しを消す地面の材料（敷地・街並みの区画の砂利と草） */
export const GROUND_MIX_KEYS = ['l.ground', 'l.nbLotA', 'l.nbLotB', 'l.nbLotC', 'l.far'];

const FN = `
// groundMix: 向き・大きさを変えた 2 枚を、ゆるい斑で混ぜる
float gmHash( vec2 p ) { p = fract( p * vec2( 123.34, 345.45 ) ); p += dot( p, p + 34.345 ); return fract( p.x * p.y ); }
float gmNoise( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( gmHash( i ), gmHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( gmHash( i + vec2( 0.0, 1.0 ) ), gmHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
const mat2 gmRot = mat2( 0.80, 0.60, -0.60, 0.80 );
vec2 gmUv2( vec2 uv ) { return gmRot * uv * 0.79 + vec2( 0.37, 0.61 ); }
float gmWeight( vec2 uv ) { return smoothstep( 0.35, 0.65, gmNoise( uv * 0.9 ) ); }
`;

export function applyGroundMix(m: THREE.Material): void {
  if ((globalThis as { __NO_GROUND_MIX?: boolean }).__NO_GROUND_MIX) return;
  const std = m as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial || !std.map) return;
  // 材料は使い回される（styles/textures の控え）。2 度足さない・ほかの足し込み（roomProbe）を消さない
  if (m.userData.groundMix) return;
  m.userData.groundMix = true;
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, renderer) => {
    prev?.call(m, sh, renderer);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\n' + FN)
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          float gmW = gmWeight( vMapUv );
          vec4 gmColor = mix( texture2D( map, vMapUv ), texture2D( map, gmUv2( vMapUv ) ), gmW );
          // 2〜5m ほどの、ごくゆるい明暗（±5%）
          gmColor.rgb *= 0.95 + 0.1 * ( 0.6 * gmNoise( vMapUv * 0.31 + 7.0 ) + 0.4 * gmNoise( vMapUv * 0.83 + 3.0 ) );
          diffuseColor *= gmColor;
        #endif`,
      );
    // 凹凸も同じ所で切り替える（向きを変えた側は、法線の xy を元の向きに回し戻す）
    const nf = THREE.ShaderChunk.normal_fragment_maps.replace(
      'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
      `vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
      vec3 gmN = texture2D( normalMap, gmUv2( vNormalMapUv ) ).xyz * 2.0 - 1.0;
      gmN.xy = gmN.xy * gmRot;
      mapN = normalize( mix( mapN, gmN, gmWeight( vNormalMapUv ) ) );`,
    );
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', nf);
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|groundMix';
  m.needsUpdate = true;
}
