/**
 * 決めの 1 枚の現像（スイッチ heroShot）。Blender から、太陽・空・照明を分けた絵（.shot）を受け取り、画面で 1 枚に仕上げる。
 * 描き直さずに、それぞれの強さ・露出・窓の外の明るさ・色の暖かさを変えられる。階調は歩く画面と同じ（bakedShader.ts）。
 */
import * as THREE from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { installAgxLook } from './bakedShader';
import type { ShotRecord } from './shotJob';

export interface ShotAlign {
  edges: number;
  over1: number;
  over2: number;
  over4: number;
  lumps: number;
  same: number;
  limit: number;
}
export interface ShotFile {
  width: number;
  height: number;
  interior: boolean;
  /** 描かなかった理由 */
  refused?: string;
  spots?: { x: number; y: number; n: number }[];
  align: ShotAlign;
  record: ShotRecord;
  info: { seconds: number; device: string; samples: number; blender: string };
  layers: Map<string, THREE.DataTexture>;
}

/** 手直しの値。強さは段（1 = 2 倍）、暖かさは −1〜1 */
export interface ShotGrade {
  sun: number;
  sky: number;
  lamp: number;
  exposure: number;
  outside: number;
  warm: number;
}
export const NEUTRAL: ShotGrade = { sun: 0, sky: 0, lamp: 0, exposure: 0, outside: 0, warm: 0 };

export function readShot(buf: ArrayBuffer): ShotFile {
  const d = new DataView(buf);
  if (d.byteLength < 8 || d.getUint32(0, false) !== 0x48534854) throw new Error('決めの1枚のファイルではありません');
  const len = d.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  const layers = new Map<string, THREE.DataTexture>();
  let at = 8 + len;
  for (const l of head.layers as { name: string; bytes: number }[]) {
    const e = new EXRLoader().setDataType(THREE.HalfFloatType).parse(buf.slice(at, at + l.bytes)) as unknown as { data: Uint16Array<ArrayBuffer>; width: number; height: number; format: THREE.PixelFormat };
    const t = new THREE.DataTexture(e.data, e.width, e.height, e.format, THREE.HalfFloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    layers.set(l.name, t);
    at += l.bytes;
  }
  return { width: head.width, height: head.height, interior: !!head.interior, refused: head.refused, spots: head.spots, align: head.align, record: head.record, info: { seconds: head.seconds, device: head.device, samples: head.samples, blender: head.blender }, layers };
}

const GROUPS = ['sun', 'sky', 'lamp'] as const;
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

type RGB = [number, number, number];
/**
 * 昼の室内で、窓の青い光と照明の電球色が混ざるとき、それぞれの色の寄りを半分ほど別々に戻す倍率（明るさは変えない）。
 * 1 つの補正で直すと、電球色に合わせて戻した分だけ窓の光が青くなり、窓の近くの黒や灰色の家具が青く写る。夕方・夜は、色の差が見どころなので戻さない
 */
export function groupTint(f: ShotFile): { sky: RGB; lamp: RGB } {
  const one: RGB = [1, 1, 1];
  const tod = f.record.light.timeOfDay;
  if (!f.interior || (tod !== 'day' && tod !== 'morning')) return { sky: one, lamp: one };
  const px = (n: string) => f.layers.get(n)?.image.data as unknown as Uint16Array | undefined;
  const half = THREE.DataUtils.fromHalfFloat;
  const alb = px('albedo')!;
  const al = px('in.alpha')!;
  const of = (name: string): RGB => {
    const a = px(name);
    if (!a) return one;
    const s: RGB = [0, 0, 0];
    for (let i = 0; i < f.width * f.height; i += 7) {
      if (half(al[i * 4]) < 0.98) continue;
      const c = [0, 1, 2].map((k) => half(a[i * 4 + k]) / Math.max(0.04, half(alb[i * 4 + k])));
      const l = lum(c[0], c[1], c[2]);
      if (l > 1e-6) for (const k of [0, 1, 2]) s[k] += c[k] / l;
    }
    const l = lum(...s);
    if (!l) return one;
    const w = s.map((v) => (l / Math.max(1e-6, v)) ** 0.55);
    const back = l / lum(s[0] * w[0], s[1] * w[1], s[2] * w[2]);
    return w.map((v) => v * back) as RGB;
  };
  return { sky: of('in.sky'), lamp: of('in.lamp') };
}

/**
 * おすすめの露出。室内は、歩く画面と同じ考え方（部屋の光の平均をそろえ、色の寄りを途中まで戻す）。日だまりに引っぱられないよう、明るい 3 割は外す。
 * 昼と夜の外観は固定。夕景の外観は、絵の平均に合わせる
 */
export function autoGain(f: ShotFile, tint = groupTint(f)): [number, number, number] {
  const day = f.record.light.timeOfDay === 'day' || f.record.light.timeOfDay === 'morning';
  if (!f.interior && day) return [1.35 / 1.9, 1.35 / 1.9, 1.35 / 1.9];
  // 夜の外観: 平均にそろえると、暗い外壁を昼のように持ち上げて窓が白く飛ぶ。窓の灯りが電球色に写る明るさで固定する
  if (!f.interior && f.record.light.timeOfDay === 'night') return [0.95, 0.95, 0.95];
  const px = (n: string) => f.layers.get(n)?.image.data as unknown as Uint16Array | undefined;
  const half = THREE.DataUtils.fromHalfFloat;
  const alb = px('albedo')!;
  const al = px('in.alpha')!;
  const src = GROUPS.flatMap((g) => (px(`in.${g}`) ? [{ a: px(`in.${g}`)!, t: g === 'sun' ? [1, 1, 1] : tint[g] }] : []));
  const list: [number, number, number, number][] = [];
  for (let i = 0; i < f.width * f.height; i += 7) {
    if (half(al[i * 4]) < 0.98) continue;
    const c = [0, 1, 2].map((k) => src.reduce((s, { a, t }) => s + half(a[i * 4 + k]) * t[k], 0) / Math.max(0.04, half(alb[i * 4 + k])));
    const l = lum(c[0], c[1], c[2]);
    if (l > 1e-6) list.push([l, c[0], c[1], c[2]]);
  }
  if (!list.length) return [1, 1, 1];
  list.sort((a, b) => a[0] - b[0]);
  const use = list.slice(0, Math.max(1, Math.floor(list.length * 0.7)));
  const mean = Math.exp(use.reduce((s, a) => s + Math.log(a[0]), 0) / use.length);
  const avg = [1, 2, 3].map((k) => use.reduce((s, a) => s + a[k] / a[0], 0) / use.length);
  // 夕方・夜の室内は、昼より落とす（歩く画面の MOOD と同じ考え方）
  const key = (f.interior ? (day ? 0.52 : f.record.light.timeOfDay === 'night' ? 0.36 : 0.42) : 0.21) / mean;
  const wb = avg.map((c) => (1 / Math.max(1e-3, c)) ** (day ? 0.75 : 0.35));
  const back = lum(avg[0], avg[1], avg[2]) / lum(avg[0] * wb[0], avg[1] * wb[1], avg[2] * wb[2]);
  return wb.map((w) => w * back * key) as [number, number, number];
}

/**
 * 昼の室内から見た窓の外の明るさ。日なたが見える窓は 1（そのまま）、日陰の側しか見えない窓は、外が夕方のように沈むので、
 * 建築写真と同じに外の露出を上げる（2.4 倍まで）。空の絵には、その半分（段の数で）だけ掛ける
 */
export function outsideGain(f: ShotFile): number {
  const tod = f.record.light.timeOfDay;
  if (!f.interior || (tod !== 'day' && tod !== 'morning')) return 1;
  const px = (n: string) => f.layers.get(n)?.image.data as unknown as Uint16Array | undefined;
  const half = THREE.DataUtils.fromHalfFloat;
  const al = px('out.alpha');
  const alb = px('albedo');
  const src = GROUPS.map((g) => px(`out.${g}`)).filter((a) => !!a);
  if (!al || !alb || !src.length) return 1;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < f.width * f.height; i += 5) {
    if (half(al[i * 4]) < 0.98) continue;
    const e = lum(...([0, 1, 2].map((k) => src.reduce((s, a) => s + half(a[i * 4 + k]), 0) / Math.max(0.04, half(alb[i * 4 + k]))) as RGB));
    if (e > 1e-5) {
      sum += Math.log(e);
      n++;
    }
  }
  return n < 50 ? 1 : Math.min(2.4, Math.max(1, OUTSIDE / Math.exp(sum / n)));
}
/** 窓の外の面が受ける光の、写したい明るさ（室内の 0.52 より明るい） */
const OUTSIDE = 0.95;

const FRAG = /* glsl */ `
#include <common>
#include <tonemapping_pars_fragment>
varying vec2 vUv;
uniform sampler2D tSunIn, tSkyIn, tLampIn, tGlow, tAlphaIn, tSunOut, tSkyOut, tLampOut, tAlphaOut, tAlbedo, tPlate;
uniform vec3 gain, outside, skyGain, tintSky, tintLamp;
uniform vec3 power;
uniform float hasOut;
uniform vec2 pixel;
vec3 look( vec3 c ) { return CustomToneMapping( c ); }
void main() {
	float a = texture2D( tAlphaIn, vUv ).r, b = hasOut * texture2D( tAlphaOut, vUv ).r;
	// 室内と外の境の画素は、色も光も 2 つの面が混ざっている。となりの混ざっていない画素の値を使う（窓枠の縁に白い点線が出るのを防ぐ）
	vec2 q = vUv;
	if ( hasOut > 0.5 && a > 0.0 && a < 0.98 ) {
		float top = a;
		for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
			vec2 t = vUv + vec2( x, y ) * pixel;
			float k = texture2D( tAlphaIn, t ).r;
			if ( k > top + 0.001 ) { top = k; q = t; }
		}
	}
	vec3 i = texture2D( tSunIn, q ).rgb * power.x + texture2D( tSkyIn, q ).rgb * tintSky * power.y + texture2D( tLampIn, q ).rgb * tintLamp * power.z;
	i /= max( texture2D( tAlphaIn, q ).r, 1e-3 );
	vec3 alb = max( texture2D( tAlbedo, q ).rgb, vec3( 0.04 ) );
	vec3 g = i * gain;
	// 日だまり: 光の強さだけを抑える（床の木目は残す）。壁や天井へのはね返りは、実際の比のまま計算してある
	vec3 lit = g / alb;
	float e = luminance( lit );
	const float T = 1.9;
	// 窓ぎわの枠・見込みは、空の光だけを強く受けて青い帯に写る。明るい所ほど、青の寄りを抜く（日なたの暖かい色はそのまま）
	if ( hasOut > 0.5 && lit.b > lit.r ) g = mix( g, alb * e, 0.85 * smoothstep( 0.5, 1.6, e ) );
	if ( hasOut > 0.5 && e > T ) g *= pow( e / T, -0.82 );
	g += texture2D( tGlow, vUv ).rgb / max( a, 1e-3 ) * min( 1.0, power.z );
	vec3 o = ( texture2D( tSunOut, vUv ).rgb * power.x + texture2D( tSkyOut, vUv ).rgb * power.y + texture2D( tLampOut, vUv ).rgb * power.z ) / max( b, 1e-3 );
	vec3 sky = texture2D( tPlate, vUv ).rgb;
	float rest = max( 0.0, 1.0 - a - b );
	gl_FragColor = vec4( look( g ) * a + look( o * outside ) * b + clamp( sky * skyGain, 0.0, 1.0 ) * rest, 1.0 );
	#include <colorspace_fragment>
}`;

export class Developer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly mat: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly auto: [number, number, number];
  private readonly out: number;

  constructor(
    readonly file: ShotFile,
    plate: THREE.Texture | null,
  ) {
    installAgxLook();
    const tint = groupTint(file);
    this.auto = autoGain(file, tint);
    this.out = outsideGain(file);
    this.renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(file.width, file.height, false);
    this.renderer.toneMappingExposure = 1.9;
    const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    black.needsUpdate = true;
    const t = (n: string) => ({ value: file.layers.get(n) ?? black });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tSunIn: t('in.sun'), tSkyIn: t('in.sky'), tLampIn: t('in.lamp'), tGlow: t('in.glow'), tAlphaIn: t('in.alpha'),
        tSunOut: t('out.sun'), tSkyOut: t('out.sky'), tLampOut: t('out.lamp'), tAlphaOut: t('out.alpha'),
        tAlbedo: t('albedo'), tPlate: { value: plate ?? black },
        tintSky: { value: new THREE.Vector3(...tint.sky) }, tintLamp: { value: new THREE.Vector3(...tint.lamp) },
        gain: { value: new THREE.Vector3() }, outside: { value: new THREE.Vector3(1, 1, 1) }, skyGain: { value: new THREE.Vector3(1, 1, 1) }, power: { value: new THREE.Vector3(1, 1, 1) },
        pixel: { value: new THREE.Vector2(1 / file.width, 1 / file.height) },
        hasOut: { value: file.layers.has('out.alpha') ? 1 : 0 },
        toneMappingExposure: { value: 1.9 },
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: FRAG,
      depthTest: false,
      toneMapped: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  draw(g: ShotGrade) {
    const u = this.mat.uniforms;
    const k = 2 ** g.exposure;
    const w = [1 + 0.16 * g.warm, 1, 1 - 0.2 * g.warm];
    u.gain.value.set(this.auto[0] * k * w[0], this.auto[1] * k, this.auto[2] * k * w[2]);
    const o = this.file.interior ? 2 ** g.outside : k;
    u.outside.value.setScalar(o * this.out);
    u.skyGain.value.setScalar(o * Math.sqrt(this.out));
    u.power.value.set(2 ** g.sun, 2 ** g.sky, 2 ** g.lamp);
    this.renderer.render(this.scene, this.cam);
  }

  /** 記録（モデルの版・日時・素材の一覧）を中に入れた PNG */
  async png(g: ShotGrade): Promise<Uint8Array> {
    this.draw(g);
    const blob = await new Promise<Blob>((ok, ng) => this.renderer.domElement.toBlob((b) => (b ? ok(b) : ng(new Error('画像にできませんでした'))), 'image/png'));
    return pngWithText(new Uint8Array(await blob.arrayBuffer()), 'Description', JSON.stringify({ ...this.file.record, grade: g, outline: this.file.align, render: this.file.info }));
  }

  dispose() {
    for (const t of this.file.layers.values()) t.dispose();
    this.mat.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** PNG に文字（UTF-8）を入れる（iTXt。見出しの直後に置く） */
export function pngWithText(png: Uint8Array, key: string, text: string): Uint8Array {
  const body = new TextEncoder().encode(`iTXt${key}\0\0\0\0\0${text}`);
  const out = new Uint8Array(png.length + body.length + 8);
  const v = new DataView(out.buffer);
  const at = 33;
  out.set(png.subarray(0, at));
  v.setUint32(at, body.length - 4);
  out.set(body, at + 4);
  v.setUint32(at + 4 + body.length, crc32(body));
  out.set(png.subarray(at), at + 8 + body.length);
  return out;
}
/** PNG に入れた文字を読む（無ければ null） */
export function pngText(png: Uint8Array, key: string): string | null {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 8 < png.length; ) {
    const n = v.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (type === 'iTXt') {
      const s = new TextDecoder().decode(png.subarray(at + 8, at + 8 + n));
      if (s.startsWith(`${key}\0`)) return s.slice(key.length + 5);
    }
    at += n + 12;
  }
  return null;
}
