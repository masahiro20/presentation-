/**
 * 想定の街並みを出しているときの、画面の光の決まり（three に依らない純粋な関数。日照の計算には関わらない）。
 *
 * 日照を見る画面なので、影がひと目で読めることを先に決め、そこから光の強さを出す:
 *  - 地面（水平な面）の「影の明るさ ÷ 日なたの明るさ」を太陽の高さごとに決め、間接光はそれに合わせて解く
 *    （間接光を固定にすると、日が低いほど直射の当たりが弱まり、影が日なたに埋もれる）
 *  - 日が低いほど、日なたはあたたかい色・日陰は空の色（わずかに青い灰色。青黒くしない）
 *  - 露出は、目が慣れる分だけ日が低いほど上げる
 */
export type RGB = [number, number, number];

export interface TownLight {
  /** 直射（太陽に正対した面の強さ）と色 */
  sun: number;
  sunColor: RGB;
  /** 水平な面が受ける間接光の合計（空の絵の分 + 半球の光の分） */
  ambient: RGB;
  /** 下向きの面が受ける、地面の照り返し */
  bounce: RGB;
  /** 影 ÷ 日なた（水平な面・線形の明るさ） */
  shade: number;
  exposure: number;
}

export const lumRGB = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 太陽の高さ (rad) → 画面の光 */
export function townLight(elev: number): TownLight {
  const s = Math.max(0, Math.sin(elev));
  // 地平線のすぐ上で直射を消し込む
  const up = Math.max(0, Math.min(1, elev / 0.1));
  /** 日の低さ 0（35°以上）..1（地平線） */
  const low = 1 - ease(0, 0.62, elev);
  const sun = mix(4.5, 2.5, low) * up;
  const sunColor: RGB = [1, mix(0.94, 0.74, low), mix(0.86, 0.48, low)];
  const direct = sun * Math.max(s, 0.03) * lumRGB(sunColor);
  // 影 ÷ 日なた。実際の晴れの日は 0.12〜0.3。日なたが飛ばず影の中の物も見えるよう、昼は少し明るめに
  const shade = mix(0.3, 0.33, low) + 0.7 * (1 - up);
  const amb = up > 0 ? (direct * Math.min(shade, 0.9)) / (1 - Math.min(shade, 0.9)) : 0;
  // __NO_townLight: 第 1 段階の動き（間接光が日の高さによらずほぼ一定）
  const a = (globalThis as { __NO_townLight?: boolean }).__NO_townLight ? 2 : Math.max(amb, 0.12);
  const tint: RGB = [mix(0.98, 0.985, low), mix(0.995, 0.99, low), mix(1.08, 1.06, low)];
  const k = a / lumRGB(tint);
  const ambient: RGB = [tint[0] * k, tint[1] * k, tint[2] * k];
  // 照り返し: 日の当たった地面の色。日が低いほど弱い
  const b = 0.2 * (direct + a);
  const bounce: RGB = [b * 1.08 * sunColor[0], b * 1.06 * mix(1, sunColor[1], 0.6), b * mix(1, sunColor[2], 0.6)];
  // 日なたの地面の明るさが、昼の 1 に対して日の入り前で 0.8 になるまで目を慣らす
  const lit = direct + a;
  const exposure = Math.min(4.4, (3.6 * mix(1, 0.8, low)) / Math.max(0.25, lit));
  return { sun, sunColor, ambient, bounce, shade: a / lit, exposure };
}

/** 空の絵が水平な面に当てる光（強さ 1 のとき。半球の余弦で重み付けした平均 × π） */
export function skyIrradiance(d: ArrayLike<number>, w: number, h: number): RGB {
  const s: RGB = [0, 0, 0];
  let wt = 0;
  for (let y = Math.floor(h / 2); y < h; y += 4) {
    const el = ((y + 0.5) / h - 0.5) * Math.PI;
    const k = Math.sin(el) * Math.cos(el);
    for (let x = 0; x < w; x += 8) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) s[c] += d[i + c] * k;
      wt += k;
    }
  }
  return [(s[0] / wt) * Math.PI, (s[1] / wt) * Math.PI, (s[2] / wt) * Math.PI];
}

/** 間接光を、空の絵（ガラスの映り込みも兼ねる）と半球の光に分ける。足し合わせがちょうど ambient になる */
export function splitAmbient(ambient: RGB, sky: RGB): { env: number; hemi: RGB } {
  // 空の絵は間接光の 6 割まで。どの色も超えない
  const env = Math.min(0.5, (0.6 * lumRGB(ambient)) / Math.max(1e-3, lumRGB(sky)), ...ambient.map((a, i) => (0.96 * a) / Math.max(1e-3, sky[i])));
  return { env, hemi: [ambient[0] - sky[0] * env, ambient[1] - sky[1] * env, ambient[2] - sky[2] * env] };
}
