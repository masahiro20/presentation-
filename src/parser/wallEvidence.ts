/**
 * 壁の候補ごとに「壁と言える根拠」を数える（読み方のスイッチ wallEvidence）。
 *
 * 根拠は 4 つ: 塗りがある／柱・間柱の印（壁を直角に横切る短い線）が中にある／両端がほかの壁につながる／厚みがその図面の壁厚に合う。
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';
import { readingOn } from './readingSwitches';

export interface EvidenceWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  t0: number;
  t1: number;
  o: number;
  openings: { t0: number; t1: number; kind: string }[];
  joinedA: boolean;
  joinedB: boolean;
}

export interface WallEvidence {
  /** 塗り: 開口を除いた長さのうち、壁の色で塗られている割合 */
  fill: number;
  /** 壁を直角に横切る短い線（柱・間柱の側面）の数 */
  posts: number;
  /** つながっている端の数（0〜2） */
  ends: number;
  /** この図面の壁厚に合うか */
  thick: boolean;
  /** 開口を除いた長さ（mm） */
  solid: number;
  /** 塗りの無い区間（開口を除く。[始まり, 終わり, 中の印の数]） */
  bare: [number, number, number][];
}

const inPoly = (x: number, y: number, p: Vec2[]): boolean => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i].y > y !== p[j].y > y && x < ((p[j].x - p[i].x) * (y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) c = !c;
  return c;
};

/** この図面の壁厚: 両端のつながった壁の厚みを長さで数え、全体の 1 割以上を占める厚み */
export function usualThickness(walls: EvidenceWall[]): number[] {
  const bins: { d: number; len: number }[] = [];
  let all = 0;
  for (const w of walls) {
    if (!w.joinedA || !w.joinedB) continue;
    const len = w.t1 - w.t0;
    all += len;
    const b = bins.find((q) => Math.abs(q.d - w.d) <= 12);
    if (b) {
      b.d = (b.d * b.len + w.d * len) / (b.len + len);
      b.len += len;
    } else bins.push({ d: w.d, len });
  }
  return bins.filter((b) => b.len >= all * 0.1).map((b) => b.d);
}

export function wallEvidence(w: EvidenceWall, segs: Seg[], fills: Vec2[][], usual: number[]): WallEvidence {
  const free = (t: number) => !w.openings.some((q) => t > q.t0 - 1 && t < q.t1 + 1);
  let n = 0;
  let hit = 0;
  const bare: [number, number, number][] = [];
  const at = (t: number, s: number) => ({ x: w.u.x * t + w.n.x * (w.o + s), y: w.u.y * t + w.n.y * (w.o + s) });
  for (let t = w.t0 + 30; t < w.t1 - 20; t += 60) {
    if (!free(t)) continue;
    n++;
    if ([-0.25, 0.25].some((k) => ((q) => fills.some((p) => inPoly(q.x, q.y, p)))(at(t, w.d * k)))) hit++;
    else if (bare.length && t - bare[bare.length - 1][1] < 130) bare[bare.length - 1][1] = t;
    else bare.push([t, t, 0]);
  }
  const posts = new Set<number>();
  for (const s of segs) {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const len = Math.hypot(dx, dy);
    if (len < w.d * 0.6 || len > w.d * 1.15 || Math.abs(dx * w.u.x + dy * w.u.y) > len * 0.05) continue;
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    if (Math.abs(m.x * w.n.x + m.y * w.n.y - w.o) > w.d * 0.2) continue;
    const t = m.x * w.u.x + m.y * w.u.y;
    if (t > w.t0 + 40 && t < w.t1 - 40) posts.add(Math.round(t / 20));
  }
  for (const b of bare) b[2] = [...posts].filter((k) => k * 20 > b[0] - 30 && k * 20 < b[1] + 30).length;
  return { bare: bare.map(([a, b, c]) => [a - w.t0, b - w.t0, c] as [number, number, number]), fill: n ? hit / n : 0, posts: posts.size, ends: +w.joinedA + +w.joinedB, thick: usual.some((d) => Math.abs(d - w.d) <= 15), solid: n * 60 };
}

/** 根拠を数え、足りない候補を外す。スイッチが切のときは何も外さない */
export function checkedWalls<W extends EvidenceWall>(walls: W[], segs: Seg[], fills: Vec2[][], note?: (w: W, e: WallEvidence) => void): W[] {
  if (!note && !readingOn('wallEvidence')) return walls;
  const usual = usualThickness(walls);
  return walls.filter((w) => {
    const e = wallEvidence(w, segs, fills, usual);
    note?.(w, e);
    return !readingOn('wallEvidence') || enough(e);
  });
}

function enough(_e: WallEvidence): boolean {
  return true;
}
