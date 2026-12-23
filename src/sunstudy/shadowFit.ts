/**
 * 画面の影のカメラ（平行投影）の合わせ方。three に依らない計算で、点検（計算した影と画面の影の一致）からも使う。
 */
export interface ShadowRegion {
  /** 影を描く円の中心 (x, z) と半径 (m) */
  x: number;
  z: number;
  radius: number;
  /** その中の物の低い所・高い所（ワールド y） */
  y0: number;
  y1: number;
}
export interface ShadowBox {
  /** 光源の位置と、向く先（ワールド） */
  position: [number, number, number];
  target: [number, number, number];
  left: number;
  right: number;
  top: number;
  bottom: number;
  near: number;
  far: number;
}

/**
 * 円柱（円 × 高さ）がちょうど入る箱。日が低いほど、光から見た地面は縦につぶれるので、同じ細かさのまま広い範囲を覆える
 * （正方形の箱だと、広げた分だけ影の縁が粗くなる）
 */
export function fitShadowBox(dir: { x: number; y: number; z: number }, region: ShadowRegion): ShadowBox {
  // __NO_townShadowFit: 第 1 段階の範囲（110 m。遠くの家に影が無い）
  const r = (globalThis as { __NO_townShadowFit?: boolean }).__NO_townShadowFit ? { ...region, radius: Math.min(110, region.radius) } : region;
  const s = Math.max(0.02, dir.y);
  const c = Math.sqrt(Math.max(0, 1 - s * s));
  const mid = (r.y0 + r.y1) / 2;
  const half = (r.y1 - r.y0) / 2;
  const v = r.radius * s + half * c + 1;
  const depth = r.radius * c + half * s;
  const D = depth + 20;
  return {
    position: [r.x + dir.x * D, mid + dir.y * D, r.z + dir.z * D],
    target: [r.x, mid, r.z],
    left: -r.radius,
    right: r.radius,
    top: v,
    bottom: -v,
    near: 1,
    far: D + depth + 20,
  };
}
