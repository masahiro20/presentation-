/**
 * 実写の素材を、GPU にそのまま置ける縮めた形式（KTX2・ETC1S）で読む（スイッチ lightPhotos）。
 * 開く計算は three.js の裏の働き手が行うので、画面は止まらない。元の写真（JPEG）は、書き出しと、使えない端末のために残している。
 * 作り方・出どころは public/tex/README.md（scripts/tex/encodeKtx2.mjs）。
 */
import * as THREE from 'three';
import means from './photoMeans.json';

export interface LightPhoto {
  diff: THREE.Texture;
  nor: THREE.Texture;
  rough: THREE.Texture;
  /** 写真の平均の色（線形）と平均の粗さ */
  mean: [number, number, number];
  meanRough: number;
  /** 見本板（仕様の一覧の小さな絵）用の、小さな写真 */
  chip: HTMLImageElement;
}

/** この端末の GPU が使える縮め方（three.js の KTX2Loader が見る形で返す） */
function supportOf(gl: WebGL2RenderingContext) {
  return { extensions: { has: (n: string) => !!gl.getExtension(n), get: (n: string) => gl.getExtension(n) } };
}

export async function loadLightPhotos(base: string, ids: string[], loadImage: (url: string) => Promise<HTMLImageElement>): Promise<Map<string, LightPhoto>> {
  const { KTX2Loader } = await import('three/examples/jsm/loaders/KTX2Loader.js');
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) throw new Error('WebGL2 が使えません');
  const loader = new KTX2Loader().setWorkerLimit(3);
  loader.detectSupport(supportOf(gl) as unknown as THREE.WebGLRenderer);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  const read = async (url: string, srgb: boolean) => {
    const t = (await loader.loadAsync(url)) as THREE.Texture;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 16;
    return t;
  };
  try {
    const out = new Map<string, LightPhoto>();
    await Promise.all(
      ids.map(async (id) => {
        const m = (means as unknown as Record<string, { mean: [number, number, number]; rough: number }>)[id];
        if (!m) throw new Error(`平均の色がありません: ${id}`);
        const [diff, nor, rough, chip] = await Promise.all([read(`${base}${id}/diff.ktx2`, true), read(`${base}${id}/nor.ktx2`, false), read(`${base}${id}/rough.ktx2`, false), loadImage(`${base}${id}/chip.webp`)]);
        out.set(id, { diff, nor, rough, mean: m.mean, meanRough: m.rough, chip });
      }),
    );
    return out;
  } finally {
    loader.dispose();
  }
}
