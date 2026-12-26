import type { Floor, Vec2, Wall } from '../core/types';

/**
 * 外壁の線の途中に残った、窓でも戸でもない隙間をふさぐ。
 * まっすぐ続く 2 枚の外壁の間に家の外形の辺が通っているのに壁が無いと、立面・パースで床から天井までの細い穴が空き、中が見える。
 *   - 半間ほど（600 以下）: 柱と柱の間の壁の線が片側だけ読めなかった所。1 枚の壁につなぐ
 *   - 戸 1 枚の幅（600〜1,000）: 1 階の廊下・玄関・台所・水まわりなど、外へ出入りする部屋なら、戸の記号が読めなかった所とみて、
 *     壁をつなぎ、確信度の低い外への戸を置く（注意に出して確かめてもらう）。収納・寝室・2 階などは、壁の描き落としとみて壁だけつなぐ
 * それより広い隙間は、開いた車庫・ポーチの間口のことがあるので触らない。切り替え: globalThis.__NO_WALL_GAP_CLOSE
 */
export const SOLID_GAP = 600;
export const DOOR_GAP = 1000;
const MIN_GAP = 150;

const OUTSIDE = new Set(['porch', 'balcony', 'garage', 'carport', 'parking', 'deck', 'terrace']);
/** 外への戸があり得る部屋 */
const PASSAGE = new Set(['hall', 'entrance', 'kitchen', 'ldk', 'living', 'dining', 'washroom']);
const lenOf = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);

/** 点が線分の中（端から inset 以上内側）で、線から tol 以内にあるか */
function onSegment(p: Vec2, a: Vec2, b: Vec2, tol: number, inset: number): boolean {
  const L = lenOf(a, b);
  if (L < 1) return false;
  const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L;
  const d = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / L;
  return d <= tol && t >= inset - 50 && t <= L - inset + 50;
}

function inside(p: Vec2, poly: Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

export function closeExteriorGaps(f: Floor): { solid: number; doors: number } {
  const out = { solid: 0, doors: 0 };
  if ((globalThis as { __NO_WALL_GAP_CLOSE?: boolean }).__NO_WALL_GAP_CLOSE) return out;
  const pair = (): boolean => {
    const ext = f.walls.filter((w) => w.exterior && !w.arc && lenOf(w.a, w.b) >= 300);
    for (const w of ext) {
      const L = lenOf(w.a, w.b);
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      for (const q of ext) {
        if (q === w || w.topMm !== q.topMm || w.balconyEdge !== q.balconyEdge || Math.abs(w.thickness - q.thickness) > 60) continue;
        const Lq = lenOf(q.a, q.b);
        const dot = ((q.b.x - q.a.x) * u.x + (q.b.y - q.a.y) * u.y) / Lq;
        if (Math.abs(dot) < 0.999) continue;
        const near = dot > 0 ? q.a : q.b;
        const far = dot > 0 ? q.b : q.a;
        const gap = (near.x - w.b.x) * u.x + (near.y - w.b.y) * u.y;
        const side = Math.abs((near.x - w.b.x) * u.y - (near.y - w.b.y) * u.x);
        if (gap < MIN_GAP || gap > DOOR_GAP || side > 40) continue;
        const mid = { x: (w.b.x + near.x) / 2, y: (w.b.y + near.y) / 2 };
        if (!f.outline.some((poly) => poly.some((p, i) => onSegment(mid, p, poly[(i + 1) % poly.length], 120, gap / 2)))) continue;
        // 別の壁がふさいでいる・途中に壁が突き当たっている所は触らない
        if (f.walls.some((k) => k !== w && k !== q && onSegment(mid, k.a, k.b, 200, 0))) continue;
        if (f.walls.some((k) => k !== w && k !== q && [k.a, k.b].some((e) => onSegment(e, w.b, near, 200, 150)))) continue;
        // 片側が屋内・反対側が屋外（部屋の外）のときだけ
        const reach = w.thickness / 2 + 250;
        const at = (s: number) => f.rooms.find((r) => inside({ x: mid.x - u.y * reach * s, y: mid.y + u.x * reach * s }, r.polygon));
        const sides = [at(1), at(-1)];
        const indoor = sides.filter((r) => r && !OUTSIDE.has(r.type));
        if (indoor.length !== 1) continue;
        merge(f, w, q, dot > 0, far, L + gap);
        if (gap <= SOLID_GAP || f.level !== 1 || !PASSAGE.has(indoor[0]!.type)) out.solid++;
        else {
          out.doors++;
          let n = 1;
          while (f.openings.some((o) => o.id === `${w.id}-G${n}`)) n++;
          f.openings.push({ id: `${w.id}-G${n}`, wallId: w.id, kind: 'door', t0: L, t1: L + gap, sill: 0, height: 2000, hingeAtStart: true, swingSide: sides[0] && !OUTSIDE.has(sides[0].type) ? -1 : 1, confidence: 0.4, service: true });
        }
        return true;
      }
    }
    return false;
  };
  for (let i = 0; i < 40 && pair(); i++);
  return out;
}

/** q を w の先へつなぎ、q の開口を w に載せ替える（start = q の a 端から w の a 端までの距離） */
function merge(f: Floor, w: Wall, q: Wall, same: boolean, far: Vec2, start: number) {
  const Lq = lenOf(q.a, q.b);
  for (const o of f.openings) {
    if (o.wallId !== q.id) continue;
    const { t0, t1 } = o;
    o.wallId = w.id;
    o.t0 = start + (same ? t0 : Lq - t1);
    o.t1 = start + (same ? t1 : Lq - t0);
    if (!same) {
      if (o.hingeAtStart != null) o.hingeAtStart = !o.hingeAtStart;
      if (o.swingSide) o.swingSide = o.swingSide === 1 ? -1 : 1;
      if (o.foldPanels) o.foldPanels = [o.foldPanels[1], o.foldPanels[0]];
    }
  }
  w.b = { ...far };
  w.joinedB = same ? q.joinedB : q.joinedA;
  f.walls.splice(f.walls.indexOf(q), 1);
}
