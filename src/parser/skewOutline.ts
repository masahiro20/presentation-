/**
 * 外形の斜めの辺を、斜めの外壁の壁芯の線にそろえる。
 *
 * 外形は升目（2cm）でなぞった輪郭を間引いて作るので、斜めの外壁に沿う所は 2〜7cm のぎざぎざの折れ線になる。
 * 縦横の壁は格子へ寄せるときに、動いた斜めの壁は端の頂点で直しているが、敷地に合わせて全体を振った家・斜めどうしが続く角は残り、
 * 3D の屋根の縁・水切り・基礎の線が波打って見えていた。
 * 斜めの外壁に沿う頂点の並びを 1 本の辺にし、角は隣の辺との交点にする。壁の無い所・縦横の辺・円弧の壁はそのまま。
 * globalThis.__NO_SKEW_OUTLINE = true で元の動き
 */
import { isArcChord } from '../core/arcWalls';
import { polygonArea } from '../core/geometry';
import type { Floor, Vec2, Wall } from '../core/types';

/** 壁芯からこれより離れた頂点は、その壁の輪郭ではない（壁の厚みの中 ＋ 升目 2 つぶん） */
const NEAR = 120;
/** ぎざぎざの 1 段とみなす短い辺。これより長い辺は、壁と平行（12° まで）のときだけ壁の輪郭とみなす */
const STEP = 300;
/** 角を、もとの頂点からこれより遠くへは動かさない */
const MOVE = 260;

interface Line {
  p: Vec2;
  u: Vec2;
}
interface Run {
  /** 沿っている斜めの外壁の線。null は、そのまま残す辺 */
  on: Line | null;
  a: Vec2;
  b: Vec2;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const off = (l: Line, p: Vec2) => -(p.x - l.p.x) * l.u.y + (p.y - l.p.y) * l.u.x;
const foot = (l: Line, p: Vec2): Vec2 => {
  const t = (p.x - l.p.x) * l.u.x + (p.y - l.p.y) * l.u.y;
  return { x: l.p.x + l.u.x * t, y: l.p.y + l.u.y * t };
};
function cross(a: Line, b: Line): Vec2 | null {
  const den = a.u.x * b.u.y - a.u.y * b.u.x;
  if (Math.abs(den) < 0.087) return null; // 5° 未満はほぼ平行
  const t = ((b.p.x - a.p.x) * b.u.y - (b.p.y - a.p.y) * b.u.x) / den;
  return { x: a.p.x + a.u.x * t, y: a.p.y + a.u.y * t };
}

/** 斜めの外壁の線。同じ線の上に続く壁は 1 本にまとめる（区間は [t0, t1] の並び） */
function skewLines(walls: Wall[]): { line: Line; spans: [number, number][] }[] {
  const out: { line: Line; spans: [number, number][] }[] = [];
  const ws = walls.filter((w) => w.exterior && !isArcChord(w)).map((w) => ({ w, L: dist(w.a, w.b) })).filter((x) => x.L >= 600);
  for (const { w, L } of ws.sort((a, b) => b.L - a.L)) {
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    if (Math.min(Math.abs(u.x), Math.abs(u.y)) < 0.0175) continue;
    const at = (l: Line, p: Vec2) => (p.x - l.p.x) * l.u.x + (p.y - l.p.y) * l.u.y;
    const same = out.find((o) => Math.abs(off(o.line, w.a)) <= 25 && Math.abs(off(o.line, w.b)) <= 25 && Math.abs(o.line.u.x * u.y - o.line.u.y * u.x) < 0.02);
    const line = same?.line ?? { p: w.a, u };
    const span = [at(line, w.a), at(line, w.b)].sort((a, b) => a - b) as [number, number];
    if (same) same.spans.push(span);
    else out.push({ line, spans: [span] });
  }
  return out;
}

/** 1 つの輪。直す所が無い・形が崩れるときは同じ配列を返す */
export function alignSkewLoop(loop: Vec2[], walls: Wall[]): Vec2[] {
  const lines = skewLines(walls);
  if (!lines.length || loop.length < 4) return loop;
  const runs: Run[] = loop.map((a, i) => {
    const b = loop[(i + 1) % loop.length];
    const L = dist(a, b);
    let on: Line | null = null;
    let best = NEAR;
    for (const { line, spans } of lines) {
      const d = Math.max(Math.abs(off(line, a)), Math.abs(off(line, b)));
      if (d > best) continue;
      if (L > STEP && Math.abs((b.x - a.x) * line.u.y - (b.y - a.y) * line.u.x) / L > 0.21) continue;
      const m = { x: (a.x + b.x) / 2 - line.p.x, y: (a.y + b.y) / 2 - line.p.y };
      const t = m.x * line.u.x + m.y * line.u.y;
      if (!spans.some(([s, e]) => t >= s - 60 && t <= e + 60)) continue;
      best = d;
      on = line;
    }
    return { on, a, b };
  });
  if (!runs.some((r) => r.on)) return loop;
  // 斜めの壁に沿う辺の並びを 1 本に。最初の切れ目から回す（ひと回り同じ線ということは無い）
  const start = runs.findIndex((r, i) => r.on !== runs[(i + runs.length - 1) % runs.length].on);
  if (start < 0) return loop;
  let merged: Run[] = [];
  for (let k = 0; k < runs.length; k++) {
    const r = runs[(start + k) % runs.length];
    const last = merged[merged.length - 1];
    if (r.on && last && last.on === r.on) last.b = r.b;
    else merged.push({ ...r });
  }
  // 壁の線に沿うと決めるのは、合わせて 400mm 以上続く並びだけ（別の壁の角をかすめた短い段は、そのままの辺）
  for (const r of merged) if (r.on && dist(r.a, r.b) < 400) r.on = null;
  // 2 本の斜めの壁の間にはさまった短い段は、角の丸まり: 捨てて 2 本の交点にする
  for (let i = 0; i < merged.length; i++) {
    const p = merged[(i + merged.length - 1) % merged.length];
    const q = merged[(i + 1) % merged.length];
    const c = merged[i];
    if (!c.on && p.on && q.on && p.on !== q.on && dist(c.a, c.b) <= STEP && cross(p.on, q.on)) {
      p.b = c.b;
      merged.splice(i, 1);
      i--;
    }
  }
  merged = merged.filter((r) => dist(r.a, r.b) > 0.5 || r.on);
  const own = (r: Run): Line | null => {
    const L = dist(r.a, r.b);
    return r.on ?? (L >= 80 ? { p: r.a, u: { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L } } : null);
  };
  const out = merged.map((r, i): Vec2 => {
    const p = merged[(i + merged.length - 1) % merged.length];
    if (!r.on && !p.on) return r.a;
    const l1 = own(p);
    const l2 = own(r);
    const x = l1 && l2 ? cross(l1, l2) : null;
    if (x && dist(x, r.a) <= MOVE) return x;
    return foot((r.on ?? p.on)!, r.a);
  });
  const area = Math.abs(polygonArea(loop));
  if (out.length < 3 || Math.abs(Math.abs(polygonArea(out)) - area) > area * 0.03 || (selfCrossing(out) && !selfCrossing(loop))) return loop;
  return out;
}

function selfCrossing(p: Vec2[]): boolean {
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (let i = 0; i < p.length; i++)
    for (let j = i + 2; j < p.length; j++) {
      if (i === 0 && j === p.length - 1) continue;
      const [a, b, c, d] = [p[i], p[i + 1], p[j], p[(j + 1) % p.length]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  return false;
}

/** 階の外形を直す（その場で書き換える） */
export function alignSkewOutline(f: Floor): void {
  if ((globalThis as { __NO_SKEW_OUTLINE?: boolean }).__NO_SKEW_OUTLINE) return;
  f.outline = f.outline.map((l) => alignSkewLoop(l, f.walls));
}
