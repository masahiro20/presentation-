/**
 * 引戸の戸袋を「壁の半分の厚みの濃い帯」で描く図面（間取り作成ソフト・サービスに多い）。
 * 壁の切れ目の片側半分に濃い帯（残った壁）と点線（引き込んだ戸の位置）があり、もう半分だけが通れる。
 * 切れ目の全幅を引戸と読んでいたので、幅が 2 倍になっていた → 帯の分を除いて、通れる幅にする（スイッチ pocketBands）。
 */
import type { Opening, Vec2, Wall } from '../core/types';

const isDark = (c?: string): boolean => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c ?? '');
  return !!m && Math.max(...m.slice(1).map((h) => parseInt(h, 16))) <= 0x90;
};

/** 濃い色の細い帯（長さ 30cm 以上・厚み 15cm まで）か */
export function isThinDark(f: { polygon: Vec2[]; color?: string }): boolean {
  if (!isDark(f.color) || f.polygon.length < 4 || f.polygon.length > 6) return false;
  const [xs, ys] = [f.polygon.map((p) => p.x), f.polygon.map((p) => p.y)];
  const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  return Math.max(w, h) >= 300 && Math.min(w, h) >= 15 && Math.min(w, h) <= 150;
}

/** 直した数を返す */
export function trimPocketBands(walls: Wall[], openings: Opening[], dark: Vec2[][]): number {
  let n = 0;
  for (const op of openings) {
    const W = op.t1 - op.t0;
    if (op.kind !== 'sliding' || W < 1000 || W > 3000) continue;
    const w = walls.find((x) => x.id === op.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const bands = dark.flatMap((poly) => {
      const ts = poly.map((p) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y);
      const os = poly.map((p) => -(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x);
      const [t0, t1, o0, o1] = [Math.min(...ts), Math.max(...ts), Math.min(...os), Math.max(...os)];
      const thin = o1 - o0 >= 15 && o1 - o0 <= w.thickness * 0.65;
      const inWall = o0 >= -w.thickness / 2 - 25 && o1 <= w.thickness / 2 + 25;
      return thin && inWall && t1 - t0 >= W * 0.35 && t1 - t0 <= W * 0.62 ? [{ t0, t1 }] : [];
    });
    const left = bands.filter((b) => Math.abs(b.t0 - op.t0) <= 60);
    const right = bands.filter((b) => Math.abs(b.t1 - op.t1) <= 60);
    // 両側に帯があるのは、2 枚の戸の板を濃く描いた引違い戸
    if (!left.length === !right.length) continue;
    if (left.length) op.t0 = Math.max(...left.map((b) => b.t1));
    else op.t1 = Math.min(...right.map((b) => b.t0));
    n++;
  }
  return n;
}
