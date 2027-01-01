/**
 * 焼いた光（.light）を読み、画面の材料に渡す（スイッチ bakedLight）。作るのは scripts/blender/bake_light.py。
 *
 * 光の使い分け（同じ光を 2 度足さない）:
 *  - 太陽の直射 … 画面の側の影で描く（今までどおり）
 *  - 空の光・照り返し・照明 … 焼いた光。大きな面は光の画像、家具・小さい部材は部屋の中の「光の点」から引く
 *  - 焼いた光が効く所では、今までの環境光・空の光・照り返しの光・窓の面の光・部屋の点の光を使わない
 * 単位: 画像の値は「受ける光 ÷ 円周率」。three.js の材料は受ける光（irradiance）を円周率で割って面の明るさにするので、読むときに円周率を掛ける。
 */
import * as THREE from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import type { LightConditions, LightGrid } from './lightJob';

export interface LightPack {
  fingerprint: string;
  conditions: LightConditions;
  grid: LightGrid;
  /** 焼いたときの、面の平均の色 */
  colors: Record<string, [number, number, number]>;
  info: { samples: number; seconds: number; device: string; blender: string; width: number; height: number; scale: number; bytes: number };
  map: THREE.DataTexture;
  /** 画像の値は、この倍率で持ち上げて入っている */
  lift: number;
  volume: THREE.Data3DTexture;
}

export function readLight(buf: ArrayBuffer): LightPack {
  const d = new DataView(buf);
  if (d.byteLength < 8 || d.getUint32(0, false) !== 0x484c4954) throw new Error('光のファイルではありません（.light を選んでください）');
  const len = d.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
  const at = 8 + len;
  const vol = new Uint16Array(buf.slice(at, at + head.vol));
  const n = head.grid.n as [number, number, number];
  const volume = new THREE.Data3DTexture(vol as unknown as Uint16Array<ArrayBuffer>, n[0], n[1], n[2] * 6);
  volume.type = THREE.HalfFloatType;
  volume.format = THREE.RGBAFormat;
  volume.minFilter = volume.magFilter = THREE.LinearFilter;
  volume.needsUpdate = true;
  const exr = new EXRLoader().setDataType(THREE.HalfFloatType).parse(buf.slice(at + head.vol, at + head.vol + head.exr)) as unknown as { data: Uint16Array<ArrayBuffer>; width: number; height: number; format: THREE.PixelFormat };
  const map = new THREE.DataTexture(exr.data, exr.width, exr.height, exr.format, THREE.HalfFloatType);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = false;
  map.colorSpace = THREE.LinearSRGBColorSpace;
  map.needsUpdate = true;
  return {
    fingerprint: head.fingerprint,
    conditions: head.conditions,
    grid: head.grid,
    colors: head.colors ?? {},
    info: { samples: head.samples, seconds: head.seconds, device: head.device, blender: head.blender, width: head.width, height: head.height, scale: head.scale, bytes: buf.byteLength },
    map,
    lift: head.lift ?? 1,
    volume,
  };
}
