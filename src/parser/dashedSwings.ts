/**
 * 開き戸の軌跡（1/4 円の弧）と開いた板を、破線で描く図面。
 *
 * 破線の線・弧は、上の棚・開けた引戸など「そこに無いもの」に使うので、壁や戸を読むときは見ない。
 * 戸の弧をすべて破線で描く図面では、開き戸が 1 枚も読めなかった。
 * 実線の戸の弧がほとんど無く、戸の幅の破線の 1/4 円が 6 本以上あるときだけ、その弧を実線として渡す。
 * 開いた板も破線で描くので、弧のどちらの端が開いた戸先かが分かる（tip に入れる）。
 * 切り替え: globalThis.__NO_DASHED_SWING
 */
import { bez, circleOf } from './doorLeaves';
import type { Arc, Seg } from './walls';
import type { Vec2 } from '../core/types';

/** 1/4 円の弧なら、中心と半径 */
function quarterOf(a: Arc): { c: Vec2; r: number } | null {
  const q = circleOf(a.p0, bez(a, 0.5), a.p3);
  if (!q || q.r < 250 || q.r > 1100) return null;
  const p = bez(a, 0.25);
  if (Math.abs(Math.hypot(p.x - q.c.x, p.y - q.c.y) - q.r) > q.r * 0.03) return null;
  const chord = Math.hypot(a.p0.x - a.p3.x, a.p0.y - a.p3.y) / q.r;
  return chord > 1.3 && chord < 1.5 ? q : null;
}

/** 戸の弧を破線で描く図面なら、戸として読む弧（板の描かれた端が分かるものは tip つき）。そうでなければ空 */
export function dashedSwings(solid: Arc[], dashed: Arc[], segs: Seg[]): Arc[] {
  if ((globalThis as { __NO_DASHED_SWING?: boolean }).__NO_DASHED_SWING) return [];
  const found = dashed.flatMap((a) => {
    const q = quarterOf(a);
    return q ? [{ a, ...q }] : [];
  });
  const door = found.filter((q) => q.r >= 450).length;
  const drawn = solid.filter((a) => (quarterOf(a)?.r ?? 0) >= 450).length;
  if (found.length < 6 || door < 3 || drawn * 4 > door) return [];
  const lines = segs.filter((s) => s.dashed && s.source !== 'fill');
  return found.map(({ a, c, r }) => {
    // 板は戸の厚みの真ん中・方立の芯に描くことがあり、弧の端から 8cm ほどずれる
    const leaf = (e: Vec2) => {
      const u = { x: (e.x - c.x) / r, y: (e.y - c.y) / r };
      return lines.some((s) => {
        const [ta, tb] = [s.a, s.b].map((p) => (p.x - c.x) * u.x + (p.y - c.y) * u.y);
        const off = [s.a, s.b].map((p) => Math.abs((p.y - c.y) * u.x - (p.x - c.x) * u.y));
        return Math.max(...off) <= 80 && Math.abs(tb - ta) <= r * 1.3 && Math.min(r, Math.max(ta, tb)) - Math.max(0, Math.min(ta, tb)) >= r * 0.75;
      });
    };
    const [l0, l1] = [leaf(a.p0), leaf(a.p3)];
    return l0 !== l1 ? { ...a, tip: l0 ? a.p0 : a.p3 } : a;
  });
}
