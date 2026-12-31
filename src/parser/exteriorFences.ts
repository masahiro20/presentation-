/**
 * 建物から離れて立つ塀・門柱の読み取り。図面に描いてあるものだけを読む（描いていない塀は足さない）。
 *
 * - 塀: 外形の外にある、壁と同じ塗りの細長い四角（厚み 9〜21cm・長さ 70cm 以上）。目隠しの壁・ポストを裏に付ける壁・敷地の角の斜めの壁。
 * - 門柱: 外形の外に 1 つだけ離れて立つ、塗りの無い細長い四角（厚み 8〜20cm・長さ 60〜120cm）。
 *
 * 高さは平面図に無いので、3D は標準の高さで立て、「要確認」に出す。
 * globalThis.__NO_EXT_FENCES = true で読まない（元の動き: 図面の独立した塀は立たない）。
 */
import type { ExteriorFence, Floor, PlanSide, Vec2 } from '../core/types';
import { focusOn } from '../core/focusSwitches';
import { bboxOf, distPointSegment, pointInPolygon } from '../core/geometry';
import type { Seg } from './walls';

/** 外形からこの距離までの塀を採る (mm)。それより遠いものは別の図の一部 */
const REACH = 3500;

export function readExteriorFences(floor: Floor, segs: Seg[], shift: Vec2 = { x: 0, y: 0 }, bounds: Partial<Record<PlanSide, number>> = {}): ExteriorFence[] {
  if ((globalThis as { __NO_EXT_FENCES?: boolean }).__NO_EXT_FENCES || !floor.outline.length) return [];
  const bb = bboxOf(floor.outline.flat());
  // 敷地の線が読めている側は敷地の中だけ。読めていない側は、家から 3.5m まで（どちらも家から 6m まで）
  const FAR = 6000;
  const lim = { l: Math.max(bounds.left != null ? bounds.left - 250 : bb.minX - REACH, bb.minX - FAR), r: Math.min(bounds.right != null ? bounds.right + 250 : bb.maxX + REACH, bb.maxX + FAR), t: Math.max(bounds.top != null ? bounds.top - 250 : bb.minY - REACH, bb.minY - FAR), b: Math.min(bounds.bottom != null ? bounds.bottom + 250 : bb.maxY + REACH, bb.maxY + FAR) };
  const near = (p: Vec2) => p.x > lim.l && p.x < lim.r && p.y > lim.t && p.y < lim.b;
  const inside = (p: Vec2) => floor.outline.some((l) => pointInPolygon(p, l));
  const gap = (p: Vec2) => {
    let d = Infinity;
    for (const l of floor.outline) for (let i = 0; i < l.length; i++) d = Math.min(d, distPointSegment(p, l[i], l[(i + 1) % l.length]));
    return d;
  };
  const moved = segs
    .filter((s) => !s.dashed)
    .map((s) => ({ a: { x: s.a.x + shift.x, y: s.a.y + shift.y }, b: { x: s.b.x + shift.x, y: s.b.y + shift.y }, fill: s.source === 'fill', color: s.color ?? '' }))
    .filter((s) => near(s.a) && near(s.b));
  // 壁の塗りの色 = 建物の壁の線に沿う塗りの縁で、いちばん多い色
  const tally = new Map<string, number>();
  for (const s of moved) {
    if (!s.fill || /^#?f{3,6}$/i.test(s.color)) continue;
    const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    if (L > 600 && gap(m) < 110) tally.set(s.color, (tally.get(s.color) ?? 0) + L);
  }
  const wallColor = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
  const out: ExteriorFence[] = [];
  const known = (p: Vec2, th: number) => floor.walls.some((w) => distPointSegment(p, w.a, w.b) < th / 2 + w.thickness / 2) || out.some((w) => distPointSegment(p, w.a, w.b) < th);
  const fast = focusOn('fastRead');
  const pairs = (list: typeof moved, dMin: number, dMax: number, lMin: number, lMax: number, use: (a: Vec2, b: Vec2, d: number) => void) => {
    const lens = fast ? Float64Array.from(list, (s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)) : null;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      if (L < lMin || L > lMax) continue;
      const u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
      for (let j = i + 1; j < list.length; j++) {
        const t = list[j];
        const M = lens ? lens[j] : Math.hypot(t.b.x - t.a.x, t.b.y - t.a.y);
        if (Math.abs(M - L) > 12) continue;
        // 向きをそろえて、端どうしが真横に並ぶか
        const same = (t.b.x - t.a.x) * u.x + (t.b.y - t.a.y) * u.y > 0;
        const [ta, tb] = same ? [t.a, t.b] : [t.b, t.a];
        const da = { x: ta.x - s.a.x, y: ta.y - s.a.y };
        const db = { x: tb.x - s.b.x, y: tb.y - s.b.y };
        if (Math.abs(da.x * u.x + da.y * u.y) > 12 || Math.abs(db.x * u.x + db.y * u.y) > 12) continue;
        const d = Math.abs(-da.x * u.y + da.y * u.x);
        if (d < dMin || d > dMax || Math.abs(Math.abs(-db.x * u.y + db.y * u.x) - d) > 8) continue;
        use({ x: (s.a.x + ta.x) / 2, y: (s.a.y + ta.y) / 2 }, { x: (s.b.x + tb.x) / 2, y: (s.b.y + tb.y) / 2 }, d);
      }
    }
  };
  const add = (a: Vec2, b: Vec2, d: number, kind: ExteriorFence['kind'], clear: number) => {
    const at = [0.1, 0.3, 0.5, 0.7, 0.9].map((t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }));
    if (at.some((p) => inside(p) || gap(p) < clear || known(p, d))) return;
    const r = (p: Vec2) => ({ x: Math.round(p.x), y: Math.round(p.y) });
    out.push({ a: r(a), b: r(b), thickness: Math.round(d), kind });
  };
  if (wallColor) pairs(moved.filter((s) => s.fill && s.color === wallColor), 85, 215, 700, 9000, (a, b, d) => add(a, b, d, 'fence', 200));
  // 塗りの無い四角: 短い辺が両端にある（4 辺そろう）ものだけ
  const strokes = moved.filter((s) => !s.fill);
  pairs(strokes, 80, 200, 600, 1250, (a, b, d) => {
    const cap = (p: Vec2) => strokes.some((s) => (!fast || (Math.abs((s.a.x + s.b.x) / 2 - p.x) <= 15 && Math.abs((s.a.y + s.b.y) / 2 - p.y) <= 15)) && Math.abs(Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) - d) <= 25 && Math.hypot((s.a.x + s.b.x) / 2 - p.x, (s.a.y + s.b.y) / 2 - p.y) <= 15);
    if (!cap(a) || !cap(b)) return;
    // ほかの線にくっついていない（家具・車・設備の一部ではない）
    const lone = !strokes.some((s) => {
      const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      if (L < 60) return false;
      return [0, 0.5, 1].some((t) => {
        const p = { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t };
        const e = distPointSegment(p, a, b);
        return e > d / 2 + 14 && e < d / 2 + 45;
      });
    });
    const straight = Math.abs(a.x - b.x) < 5 || Math.abs(a.y - b.y) < 5;
    if (lone && straight) add(a, b, d, 'post', 300);
  });
  // 3 枚以上がつながっている壁は、となりに描かれた別の図（上の階・別案）の壁
  const joined = (p: ExteriorFence, q: ExteriorFence) => [q.a, q.b].some((e) => distPointSegment(e, p.a, p.b) < 200) || [p.a, p.b].some((e) => distPointSegment(e, q.a, q.b) < 200);
  const group = out.map((_, i) => i);
  for (let i = 0; i < out.length; i++) for (let j = 0; j < i; j++) if (joined(out[i], out[j])) {
    const [a, b] = [group[i], group[j]];
    for (let k = 0; k < group.length; k++) if (group[k] === a) group[k] = b;
  }
  return out.filter((_, i) => group.filter((g) => g === group[i]).length < 3);
}
