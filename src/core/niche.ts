import type { Floor, Niche, Opening, Vec2, Wall } from './types';

/** くぼみが、壁 w の厚みの中に載っているか。載っていれば壁の始点からの範囲 (mm) */
export function wallSpan(w: Wall, a: Vec2, b: Vec2, mid: Vec2): [number, number] | null {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 200) return null;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const at = (p: Vec2) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
  if (Math.abs((mid.x - w.a.x) * -u.y + (mid.y - w.a.y) * u.x) > w.thickness / 2 + 40) return null;
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  if (Math.abs((b.x - a.x) * u.x + (b.y - a.y) * u.y) / l < 0.99) return null;
  const [t0, t1] = [Math.min(at(a), at(b)), Math.max(at(a), at(b))];
  return t0 >= -60 && t1 <= L + 60 ? [t0, t1] : null;
}

/** くぼみの脇に残す壁の長さ (mm) */
const SIDE = 60;

export type NicheCut = { niche: Niche; op: Opening };

/** この壁の区間に入るニッチ。壁を切る開口（素通し）の形で返す */
export function nichesOn(f: Floor, w: Wall, ops: Opening[]): NicheCut[] {
  const out: NicheCut[] = [];
  if (w.topMm != null || w.arc) return out;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  for (const n of f.niches ?? []) {
    const mid = { x: (n.a.x + n.b.x) / 2 + (n.dir.x * n.depth) / 2, y: (n.a.y + n.b.y) / 2 + (n.dir.y * n.depth) / 2 };
    const s = wallSpan(w, n.a, n.b, mid);
    if (!s) continue;
    const [t0, t1] = [Math.max(SIDE, s[0]), Math.min(L - SIDE, s[1])];
    if (t1 - t0 < 150 || n.height < 100) continue;
    if ([...ops, ...out.map((c) => c.op)].some((o) => o.t0 < t1 + 30 && o.t1 > t0 - 30)) continue;
    out.push({ niche: n, op: { id: n.id, wallId: w.id, kind: 'open', t0, t1, sill: n.sill, height: n.height } });
  }
  return out;
}
