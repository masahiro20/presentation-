/**
 * よく使う 12 点の素材を、実寸で「作る」（スイッチ heroMaterials。docs/specs/focus-3d/phase3.md）。
 *
 * これまでは写真 1 枚をくり返して貼っていた（板の幅・目地は写真に写ったまま、2m ごとに同じ柄）。
 * ここでは、部材の寸法（板幅・長さ・目地幅・割付の起点）から 1 枚ずつの位置を計算し、板・タイルごとに写真の別の所を使い、色をわずかに変える。
 * 長さはすべて mm。面の UV はメートルなので、描くときに 1000 を掛けて使う。
 */
import * as THREE from 'three';
import { BOARDS, HEROES, type HeroDef, type HeroId, type HeroLay } from './heroList';
import type { MatSpec } from './textures';

/** 実物に近い反射率の範囲（線形。白いクロス・白い塗装は 0.8 前後、黒い塗装でも 0.03 前後）に収めた色 */
export const ALBEDO: [number, number] = [0.03, 0.82];
export function realAlbedo(color: string): THREE.Color {
  const c = new THREE.Color(color);
  const top = Math.max(c.r, c.g, c.b);
  if (top > ALBEDO[1]) c.multiplyScalar(ALBEDO[1] / top);
  const low = Math.max(c.r, c.g, c.b);
  if (low < 1e-4) c.setRGB(ALBEDO[0], ALBEDO[0], ALBEDO[0]);
  else if (low < ALBEDO[0]) c.multiplyScalar(ALBEDO[0] / low);
  return c;
}

export interface HeroTextures { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture; mean: [number, number, number]; meanRough: number }

const COMMON = /* glsl */ `
uniform vec3 hMean; uniform vec3 hColor; uniform vec4 hTone;  // 柄の強さ・1 枚ごとの差・凹凸・粗さのむら
uniform vec2 hRough; // 平均の粗さ（写真）・目標の粗さ
uniform vec4 hSize;  // 幅・長さ（高さ）・目地・面取り
uniform vec4 hLay;   // 起点 x・y、向き（1 = 横）、ずらし（0 = 乱尺・0.5・0.333）
uniform vec4 hPhoto; // 写真 1 枚の mm・継ぎ目の明るさ・濃淡の強さ・濃淡の大きさ
float hHash( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float hNoise( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hHash( i ), hHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hHash( i + vec2( 0.0, 1.0 ) ), hHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y ); }
// 1 枚の部材: 写真の読み方と、端からの距離
struct HPiece { vec2 uv; mat2 m; float tint; vec2 edge; vec2 side; };
vec2 hMm; vec2 hDx; vec2 hDy; float hPx; HPiece hP; vec4 hTex; vec3 hNor; float hRgh;
`;

const PIECE: Record<HeroDef['kind'], string> = {
  // 板: 幅方向 x、長さ方向 y。8 枚の板の写真から 1 枚を選び、継ぎ目をまたがない所に置く
  plank: /* glsl */ `
float hJoint( float k ) { return ${BOARDS.joints.map((j, i) => (i < BOARDS.joints.length - 1 ? `k < ${i}.5 ? ${(j / BOARDS.px).toFixed(5)} : ` : (j / BOARDS.px).toFixed(5))).join('')}; }
HPiece hPiece( vec2 q ) {
  HPiece r; float W = hSize.x, L = hSize.y;
  float row = floor( q.x / W ); float fx = q.x - row * W;
  float off = hLay.w < 0.01 ? hHash( vec2( row, 7.0 ) ) : mod( row * hLay.w, 1.0 );
  float y = q.y + off * L; float cell = floor( y / L ); float fy = y - cell * L; float len = L; float id = cell * 2.0;
  if ( hLay.w < 0.01 ) { float s = L * mix( 0.36, 0.64, hHash( vec2( row, cell ) + 3.0 ) ); if ( fy < s ) len = s; else { fy -= s; len = L - s; id += 1.0; } }
  vec2 h = vec2( row, id ); float k = floor( hHash( h + 11.0 ) * 8.0 );
  float fl = step( 0.5, hHash( h + 5.0 ) ), fw = step( 0.5, hHash( h + 9.0 ) );
  float a = mix( fy, len - fy, fl ), b = mix( fx, W - fx, fw );
  // 写真の板 1 枚の端（継ぎ目）から 12mm 入った所を、板の端にする
  float slack = max( 0.0, hPhoto.x - 24.0 - len ) * hHash( h + 21.0 );
  r.uv = vec2( hJoint( k ) + ( 12.0 + slack + a ) / hPhoto.x, 1.0 - ( ${(BOARDS.first / BOARDS.px).toFixed(5)} + k * 0.125 + b / hPhoto.x ) );
  r.m = mat2( 0.0, -( 1.0 - 2.0 * fw ), 1.0 - 2.0 * fl, 0.0 );
  r.tint = ( hHash( h + 31.0 ) - 0.5 ) * 2.0;
  r.edge = vec2( min( fx, W - fx ), min( fy, len - fy ) ); r.side = vec2( fx < W * 0.5 ? -1.0 : 1.0, fy < len * 0.5 ? -1.0 : 1.0 );
  return r;
}`,
  tile: /* glsl */ `
HPiece hPiece( vec2 q ) {
  HPiece r; vec2 S = hSize.xy + hSize.z;
  float row = floor( q.y / S.y ); q.x += hLay.w > 0.01 ? mod( row, 2.0 ) * 0.5 * S.x : 0.0;
  vec2 id = floor( q / S ); vec2 f = q - id * S - hSize.z * 0.5;
  float k = floor( hHash( id + 3.0 ) * 4.0 ); vec2 c = f;
  mat2 R = k < 0.5 ? mat2( 1.0, 0.0, 0.0, 1.0 ) : k < 1.5 ? mat2( 0.0, 1.0, -1.0, 0.0 ) : k < 2.5 ? mat2( -1.0, 0.0, 0.0, -1.0 ) : mat2( 0.0, -1.0, 1.0, 0.0 );
  r.uv = R * c / hPhoto.x + vec2( hHash( id + 17.0 ), hHash( id + 29.0 ) ); r.m = R;
  r.tint = ( hHash( id + 41.0 ) - 0.5 ) * 2.0;
  r.edge = min( f, hSize.xy - f ); r.side = vec2( f.x < hSize.x * 0.5 ? -1.0 : 1.0, f.y < hSize.y * 0.5 ? -1.0 : 1.0 );
  return r;
}`,
  plain: /* glsl */ `
HPiece hPiece( vec2 q ) { HPiece r; r.uv = q / hPhoto.x; r.m = mat2( 1.0, 0.0, 0.0, 1.0 ); r.tint = 0.0; r.edge = vec2( 1e5 ); r.side = vec2( 1.0 ); return r; }`,
  // 突板: 長手（u）に木目。幅ごとに、写真の別の所を長手にずらして使う（はぎ合わせ）
  veneer: /* glsl */ `
HPiece hPiece( vec2 q ) {
  HPiece r; float leaf = max( hSize.x, 1.0 ); float i = floor( q.y / leaf );
  r.uv = vec2( q.y / hPhoto.x, q.x / hPhoto.x + hHash( vec2( i, 2.0 ) ) ); r.m = mat2( 0.0, 1.0, 1.0, 0.0 );
  r.tint = ( hHash( vec2( i, 31.0 ) ) - 0.5 ) * 2.0; r.edge = vec2( 1e5 ); r.side = vec2( 1.0 ); return r;
}`,
  end: /* glsl */ `
HPiece hPiece( vec2 q ) { HPiece r; r.uv = q / hPhoto.x; r.m = mat2( 1.0, 0.0, 0.0, 1.0 ); r.tint = 0.0; r.edge = vec2( 1e5 ); r.side = vec2( 1.0 ); return r; }`,
  metal: /* glsl */ `
HPiece hPiece( vec2 q ) { HPiece r; r.uv = q / hPhoto.x; r.m = mat2( 1.0, 0.0, 0.0, 1.0 ); r.tint = 0.0; r.edge = vec2( 1e5 ); r.side = vec2( 1.0 ); return r; }`,
};

const READ = (kind: HeroDef['kind']) => /* glsl */ `
#ifdef USE_MAP
  hMm = ( vMapUv * 1000.0 - hLay.xy ); if ( hLay.z > 0.5 ) hMm = vec2( -hMm.y, hMm.x );
  hDx = dFdx( hMm ); hDy = dFdy( hMm ); hPx = max( length( hDx ), length( hDy ) );
  hP = hPiece( hMm );
  // 読む所は板・タイルごとに飛ぶので、継ぎ目の 1 画素だけは写真の平均の色になる（目地を描く所なので見えない。導関数を渡す読み方は 2 倍以上重い）
  ${kind === 'plain' ? /* glsl */ `
  // くり返しを隠す: 濃淡だけ、向きと大きさを変えたもう 1 枚をゆるい斑で混ぜる（柄の弱いクロスは混ぜない。凹凸は細かいので 1 枚でよい）
  hTex = texture2D( map, hP.uv ); hNor = texture2D( normalMap, hP.uv ).xyz * 2.0 - 1.0; hRgh = texture2D( roughnessMap, hP.uv ).g;
  #ifdef HERO_MIX
  hTex = mix( hTex, texture2D( map, mat2( 0.66, 0.5, -0.5, 0.66 ) * hP.uv + 0.37 ), smoothstep( 0.38, 0.62, hNoise( hMm / ( hPhoto.x * 0.6 ) ) ) );
  #endif` : kind === 'metal' ? 'hTex = vec4( hMean, 1.0 ); hNor = vec3( 0.0, 0.0, 1.0 ); hRgh = hRough.x;' : /* glsl */ `
  hTex = texture2D( map, hP.uv ); hNor = texture2D( normalMap, hP.uv ).xyz * 2.0 - 1.0; hRgh = texture2D( roughnessMap, hP.uv ).g;
  ${kind === 'plank' || kind === 'tile' ? /* glsl */ `
  // 継ぎ目の両側では、写真の位置が飛ぶので画素どうしの差から選ぶ縮小画像が狂い、縫い目のようにギザつく。そこだけ細かさを決めて読む
  { vec2 q = abs( hDx ) + abs( hDy ); if ( hP.edge.x < 2.0 * q.x + hSize.z || hP.edge.y < 2.0 * q.y + hSize.z ) { float l = max( 0.0, log2( hPx / hPhoto.x * float( textureSize( map, 0 ).x ) ) );
    hTex = textureLod( map, hP.uv, l ); hNor = textureLod( normalMap, hP.uv, l ).xyz * 2.0 - 1.0; hRgh = textureLod( roughnessMap, hP.uv, l ).g; } }` : ''}`}
  ${kind === 'tile' || kind === 'plain' ? /* glsl */ `
  // 石・塗り: 写真からは濃淡だけを使う（写真の中の苔・しみの色を持ち込まない）
  hTex.rgb = hMean * dot( hTex.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) / dot( hMean, vec3( 0.2126, 0.7152, 0.0722 ) );` : ''}
  vec3 hC = hColor * ( 1.0 + ( hTex.rgb / hMean - 1.0 ) * hTone.x );
  hC *= 1.0 + hP.tint * hTone.y;
  ${kind === 'plank' ? /* glsl */ `
  // 1 枚ごとに、黄み・赤みもわずかに変える
  hC *= mix( vec3( 1.03, 1.0, 0.95 ), vec3( 0.985, 1.0, 1.035 ), hHash( hP.uv.yy * 0.0 + floor( hMm.x / hSize.x ) + 0.5 ) * 0.6 + 0.2 );` : ''}
  ${kind === 'plank' || kind === 'veneer' ? /* glsl */ `
  // 近くで見たときの導管（写真の画素より細かい筋）。離れると消える
  { vec2 g = ${kind === 'plank' ? 'hMm' : 'hMm.yx'}; float nearK = 1.0 - smoothstep( 0.25, 0.9, hPx ); if ( nearK > 0.0 ) { float p = hNoise( vec2( g.x * 3.2, g.y * 0.16 ) + hP.tint * 91.0 ); hC *= 1.0 - 0.16 * nearK * smoothstep( 0.62, 0.9, p ); } }` : ''}
  ${kind === 'end' ? /* glsl */ `
  // 木口: 幅 90mm ほどの板をはいだ集成材。1 枚ごとに芯の位置が違う弧の年輪（約 3mm）と、暗めの断面
  { float c = floor( hMm.x / 90.0 ); vec2 o = vec2( ( c + hHash( vec2( c, 1.0 ) ) ) * 90.0, -60.0 - 90.0 * hHash( vec2( c, 2.0 ) ) );
    float ring = length( hMm - o ) / 3.1 + 1.5 * hNoise( hMm * 0.06 ); float f = fract( ring ); float k = 1.0 - smoothstep( 0.9, 2.4, hPx );
    hC *= 0.82 * ( 1.0 - 0.2 * k * smoothstep( 0.55, 0.95, f ) ) * ( 1.0 - 0.18 * ( 1.0 - smoothstep( 0.25, 0.9, hPx ) ) * smoothstep( 0.6, 0.85, hNoise( hMm * 3.4 ) ) ); }` : ''}
  ${kind === 'plain' ? 'hC *= 1.0 + hPhoto.z * ( hNoise( hMm / hPhoto.w ) + 0.5 * hNoise( hMm / ( hPhoto.w * 0.37 ) + 9.0 ) - 0.75 ) * 2.0;' : ''}
  ${kind === 'plank' || kind === 'tile' ? /* glsl */ `
  // 目地・継ぎ目: 1 画素が覆う幅のうち、目地に掛かる割合だけ暗くする（離れても点線にならず、ちらつかない）
  { vec2 fw = max( abs( hDx ) + abs( hDy ), vec2( 0.05 ) ); vec2 lo = ${kind === 'plank' ? 'vec2( -0.5 )' : 'vec2( -hSize.z )'}, hi = ${kind === 'plank' ? 'vec2( 0.5 )' : 'vec2( 0.0 )'};
    vec2 c = clamp( ( min( hP.edge + fw * 0.5, hi ) - max( hP.edge - fw * 0.5, lo ) ) / fw, 0.0, 1.0 );
    hC *= mix( 1.0, hPhoto.y, max( c.x, c.y ) ); }` : ''}
  diffuseColor.rgb *= clamp( hC, 0.0, 1.0 );
#endif`;

const NORMAL = (kind: HeroDef['kind']) => /* glsl */ `
#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 mapN = hNor; mapN.xy = mapN.xy * hP.m; mapN.xy *= normalScale * hTone.z;
  ${kind === 'metal' ? /* glsl */ `
  // バイブレーション: 向きのそろわない細かい傷。近くでは傷の向きごとに光り、離れると粗さだけになる
  { float k = 1.0 - smoothstep( 0.5, 2.5, hPx ); mapN = vec3( ( hNoise( hMm * vec2( 1.9, 0.5 ) ) - hNoise( hMm.yx * vec2( 1.7, 0.45 ) + 40.0 ) ) * 0.05 * k, ( hNoise( hMm * 0.9 + 17.0 ) - 0.5 ) * 0.05 * k, 1.0 ); }` : ''}
  ${kind === 'plank' || kind === 'tile' ? /* glsl */ `
  // 面取り: 端の面取りの幅だけ、法線を外へ倒す
  { float b = max( hSize.w, 1e-3 ), fade = 1.0 - smoothstep( b, b * 5.0, hPx );
    vec2 t = vec2( hP.edge.x < b ? 1.0 - max( hP.edge.x, 0.0 ) / b : 0.0, hP.edge.y < b ? 1.0 - max( hP.edge.y, 0.0 ) / b : 0.0 );
    mapN.xy += hP.side * t * 0.7 * fade; }` : ''}
  if ( hLay.z > 0.5 ) mapN.xy = vec2( mapN.y, -mapN.x );
  normal = normalize( tbn * normalize( mapN ) );
#endif`;

/** 1 点の素材の材料を作る。写真（色合わせ前）と、面の色・粗さ（テイスト・商品の色）を渡す */
export function heroMaterial(id: HeroId, spec: MatSpec, tex: HeroTextures, lay: HeroLay = {}, side: THREE.Side = THREE.FrontSide): THREE.MeshPhysicalMaterial {
  const d = HEROES[id];
  const metal = d.kind === 'metal';
  const m = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: tex.map, normalMap: tex.normalMap, roughnessMap: tex.roughnessMap, roughness: 1, metalness: metal ? 1 : 0, side });
  if (d.coat) [m.clearcoat, m.clearcoatRoughness] = d.coat;
  const color = metal ? new THREE.Color('#c9c9c6') : realAlbedo(spec.color);
  // テイストの床は、板幅をテイストの寸法に合わせる（190 など）
  const w = d.kind === 'plank' && spec.size ? spec.size * 1000 : d.kind === 'plank' || d.kind === 'tile' ? d.w : d.kind === 'veneer' ? d.leaf : 0;
  const photoMm = d.kind === 'plank' ? (w / BOARDS.step) * BOARDS.px : d.photo.mm;
  // 板の写真の 1 枚より長い板は作れない（継ぎ目をまたぐ）。乱尺は 2 枚に割った長い方（64%）が収まる長さまで
  const len = d.kind === 'plank' ? Math.min(d.len, (photoMm - 30) / (lay.stagger && lay.stagger !== 'random' ? 1 : 0.64)) : d.kind === 'tile' ? d.h : 0;
  const stagger = d.kind === 'tile' ? (d.bond === 'half' || lay.stagger === 'half' ? 0.5 : 0) : lay.stagger === 'half' ? 0.5 : lay.stagger === 'third' ? 1 / 3 : 0;
  const u = {
    hMean: { value: new THREE.Vector3(...tex.mean) },
    hColor: { value: new THREE.Vector3(color.r, color.g, color.b) },
    hTone: { value: new THREE.Vector4(d.detail, d.vary, d.bump, d.roughVary) },
    hRough: { value: new THREE.Vector2(tex.meanRough, metal ? 0.34 : Math.max(0.2, spec.roughness ?? 0.6)) },
    hSize: { value: new THREE.Vector4(w, len, d.kind === 'tile' ? d.joint : 0, d.kind === 'plank' || d.kind === 'tile' ? d.bevel : 0) },
    hLay: { value: new THREE.Vector4(lay.ox ?? 0, lay.oy ?? 0, lay.turn ? 1 : 0, stagger) },
    hPhoto: { value: new THREE.Vector4(photoMm, d.kind === 'plank' ? 0.3 : d.kind === 'tile' ? d.jointShade : 1, d.kind === 'plain' ? d.cloud[0] : 0, d.kind === 'plain' ? d.cloud[1] : 1000) },
  };
  if (d.kind === 'plain' && d.detail > 0.1) m.defines = { ...(m.defines ?? {}), HERO_MIX: '' };
  m.userData.hero = id;
  // 外のソフトへ書き出すときは、割付の計算を渡せないので、写真をくり返して貼る今までの形に戻す（photoTextures.ts withPlainPhotos）
  const { hero: _hero, lay: _lay, ...plainSpec } = spec as MatSpec;
  m.userData.photoSpec = { spec: plainSpec };
  m.userData.heroSpec = { id, color: `#${color.getHexString()}`, roughness: u.hRough.value.y, size: [w, len], photoMm, lay };
  const patch = (x: THREE.MeshPhysicalMaterial) => {
    x.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>\n#include <normalmap_pars_fragment>\n${COMMON}${PIECE[d.kind]}`)
        // 法線・粗さの写真は、色と同じ所で読む（先に宣言しておく）
        .replace('#include <roughnessmap_pars_fragment>', '')
        .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D roughnessMap;')
        .replace('#include <map_fragment>', READ(d.kind))
        .replace('#include <roughnessmap_fragment>', `float roughnessFactor = clamp( hRough.y * ( 1.0 + ( hRgh / hRough.x - 1.0 ) * hTone.w ), 0.06, 1.0 );${metal ? '\n{ float s = hNoise( hMm * vec2( 1.7, 1.7 ) ) * 0.5 + hNoise( hMm * 0.35 + 5.0 ) * 0.5; roughnessFactor = clamp( hRough.y * ( 0.9 + 0.2 * s ), 0.1, 1.0 ); }' : ''}`)
        .replace('#include <normal_fragment_maps>', NORMAL(d.kind));
      // 法線の写真の宣言は 1 度だけ
      const at = sh.fragmentShader.indexOf('#include <normalmap_pars_fragment>');
      const tail = sh.fragmentShader.slice(at + 10).replace('#include <normalmap_pars_fragment>', '');
      sh.fragmentShader = sh.fragmentShader.slice(0, at + 10) + tail;
    };
    x.customProgramCacheKey = () => `hero:${d.kind}`;
    const plain = x.clone;
    x.clone = function (this: THREE.MeshPhysicalMaterial) {
      const c = plain.call(this) as THREE.MeshPhysicalMaterial;
      for (const k of ['groundMix', 'thinLine', 'roomProbe']) delete c.userData[k];
      patch(c);
      return c;
    } as typeof x.clone;
  };
  patch(m);
  return m;
}
