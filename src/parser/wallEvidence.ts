/**
 * 壁の候補ごとに「壁と言える根拠」を数える（読み方のスイッチ wallEvidence）。
 *
 * 根拠は 4 つ: 塗りがある／柱・間柱の印（壁を直角に横切る短い線）が中にある／両端がほかの壁につながる／厚みがその図面の壁厚に合う。
 */
import type { Floor, Opening, Vec2, Wall } from '../core/types';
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

/** 壁の端（free の側）から 200mm 以内に、直角の壁の面があるか */
function meetsCross<W extends EvidenceWall>(w: W, free: 'a' | 'b', walls: W[], drop: Set<W>): boolean {
  const t = free === 'b' ? w.t1 : w.t0;
  const p = { x: w.u.x * t + w.n.x * w.o, y: w.u.y * t + w.n.y * w.o };
  return walls.some((q) => {
    if (q === w || drop.has(q) || Math.abs(q.u.x * w.u.x + q.u.y * w.u.y) > 0.02) return false;
    const s = p.x * q.u.x + p.y * q.u.y;
    return s > q.t0 - 100 && s < q.t1 + 100 && Math.abs(p.x * q.n.x + p.y * q.n.y - q.o) - q.d / 2 < 200;
  });
}

/** 根拠を数え、足りない候補を外す。スイッチが切のときは何も外さない */
export function checkedWalls<W extends EvidenceWall>(walls: W[], segs: Seg[], fills: Vec2[][], note?: (w: W, e: WallEvidence) => void): W[] {
  const on = readingOn('wallEvidence');
  if (!note && !on) return walls;
  const usual = usualThickness(walls);
  const ev = new Map(walls.map((w) => [w, wallEvidence(w, segs, fills, usual)]));
  if (note) for (const w of walls) note(w, ev.get(w)!);
  if (!on) return walls;
  const drop = new Set<W>();
  for (const w of walls) {
    const e = ev.get(w)!;
    // 棚板の線: 塗りも柱の印も開口も無く、根拠のある壁のすぐ手前（450mm まで）を同じ長さで平行に通っている
    if (e.fill <= 0.1 && !e.posts && !w.openings.length && w.t1 - w.t0 <= 2800) {
      const len = w.t1 - w.t0;
      const back = walls.find((q) => q !== w && !drop.has(q) && Math.abs(q.u.x * w.u.x + q.u.y * w.u.y) > 0.999 && (ev.get(q)!.fill > 0.5 || ev.get(q)!.posts > 1) && Math.abs(q.o - w.o) > 180 && Math.abs(q.o - w.o) <= 450 && Math.min(q.t1, w.t1) - Math.max(q.t0, w.t0) > len * 0.85);
      (globalThis as { __cueTrace?: string[] }).__cueTrace?.push(`棚の線か 長さ ${Math.round(len)} 厚 ${Math.round(w.d)} @${Math.round(w.u.x * w.t0 + w.n.x * w.o)},${Math.round(w.u.y * w.t0 + w.n.y * w.o)} ${back ? `奥の壁まで ${Math.round(Math.abs(back.o - w.o))}` : '×'}`);
      if (back) {
        drop.add(w);
        continue;
      }
    }
    if (e.ends === 2) continue;
    // 開いた窓・戸の線: 開口の片側に壁が無い（戸は両側を壁に挟まれる）。
    // 端のすぐ先を直角の壁が通っていれば、それが枠の付く壁（廊下の突き当たりの戸など）なので、本物の戸
    const len = w.t1 - w.t0;
    const free = w.joinedA ? 'b' : 'a';
    if (len < 1600 && !meetsCross(w, free, walls, drop) && w.openings.some((o) => o.t1 - o.t0 > len * 0.6 && (free === 'b' ? w.t1 - o.t1 : o.t0 - w.t0) < 90)) {
      drop.add(w);
      continue;
    }
    // 戸の枠・通り芯の線: 塗りが無く、塗りのある壁と同じ所を、壁の厚みの中でずれて通っている
    if (e.fill > 0.1 || e.posts) continue;
    const host = walls.find((q) => {
      if (q === w || drop.has(q) || ev.get(q)!.fill < 0.6 || Math.abs(q.u.x * w.u.x + q.u.y * w.u.y) < 0.999) return false;
      const lap = Math.min(q.t1, w.t1) - Math.max(q.t0, w.t0);
      return Math.abs(q.o - w.o) < (q.d + w.d) / 2 && lap > len * 0.5;
    });
    if (!host) continue;
    drop.add(w);
    // 根拠の強い戸（円弧など）は、塗りのある壁へ移す
    for (const o of w.openings as { t0: number; t1: number; kind: string; confidence?: number; o?: number; g?: number; d?: number }[]) {
      if ((o.confidence ?? 0) < 0.75 || o.t0 < host.t0 || o.t1 > host.t1) continue;
      const list = host.openings as typeof w.openings & { confidence?: number }[];
      const hit = list.filter((q) => Math.min(q.t1, o.t1) - Math.max(q.t0, o.t0) > 60) as { confidence?: number }[];
      if (hit.some((q) => (q.confidence ?? 1) >= (o.confidence ?? 0))) continue;
      for (const q of hit) list.splice(list.indexOf(q as never), 1);
      list.push({ ...o, o: host.o, g: (host as { g?: number }).g, d: host.d } as never);
      list.sort((p, q) => p.t0 - q.t0);
    }
  }
  return drop.size ? walls.filter((w) => !drop.has(w)) : walls;
}

/**
 * 柱・間柱の印（壁の厚みいっぱいの小さな四角に斜めの線）が中にある「開口」は、壁。弱い開口（確信度 0.7 以下）だけを見る。
 * 外した数を返す
 */
export function dropOpeningsOnStuds(walls: Wall[], openings: Opening[], segs: readonly Seg[]): number {
  let n = 0;
  for (const w of walls) {
    const mine = openings.filter((o) => o.wallId === w.id && (o.confidence ?? 1) <= 0.7 && !o.heightFrom && (o.kind === 'window' || o.kind === 'sliding' || o.kind === 'door'));
    if (!mine.length) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const at = (p: Vec2) => ({ t: (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, s: (p.y - w.a.y) * u.x - (p.x - w.a.x) * u.y });
    const local = segs.filter((s) => s.source === 'stroke').map((s) => [at(s.a), at(s.b)] as const).filter(([a, b]) => Math.abs(a.s) < w.thickness && Math.abs(b.s) < w.thickness && Math.abs(a.t - b.t) < 160);
    // 斜めの線
    const diag = local.filter(([a, b]) => Math.abs(a.t - b.t) >= 18 && Math.abs(a.t - b.t) <= 135 && Math.abs(a.s - b.s) >= 70 && Math.abs(a.s - b.s) <= w.thickness + 10);
    const studs = diag.filter(([a, b]) => {
      const [t0, t1] = [Math.min(a.t, b.t), Math.max(a.t, b.t)];
      // 両側に、壁を直角に横切る線（四角の辺）がある
      const side = (t: number) => local.some(([p, q]) => Math.abs(p.t - q.t) < 3 && Math.abs((p.t + q.t) / 2 - t) < 10 && Math.abs(p.s - q.s) >= Math.abs(a.s - b.s) * 0.8);
      return side(t0) && side(t1);
    });
    // 斜めの線の無い間柱（直角の線 2 本、25〜60mm。サッシの枠と紛れるので、開口の端の 2 割は見ない）と、塗りだけの柱（90〜130mm の四角）
    const cross = local.filter(([p, q]) => Math.abs(p.t - q.t) < 3 && Math.abs(p.s - q.s) >= w.thickness * 0.6).map(([p, q]) => (p.t + q.t) / 2).sort((p, q) => p - q);
    const pairs = cross.flatMap((p, i) => cross.slice(i + 1).filter((q) => q - p >= 25 && q - p <= 60).map((q) => [p, q] as [number, number]));
    const posts = [...studs.map(([p, q]) => [Math.min(p.t, q.t), Math.max(p.t, q.t)] as [number, number]), ...squaresOn(w, segs)];
    for (const o of mine) {
      const inside = [...posts.filter(([p, q]) => p > o.t0 + 60 && q < o.t1 - 60), ...(o.kind === 'window' ? pairs : []).filter(([p, q]) => p > o.t0 + (o.t1 - o.t0) * 0.22 && q < o.t1 - (o.t1 - o.t0) * 0.22)];
      if (!inside.length) continue;
      openings.splice(openings.indexOf(o), 1);
      n++;
    }
  }
  return n;
}

/**
 * 外形を補った外壁だけで囲まれた、名前の無い区画: 図面に壁の無い所（棟と棟の間の通路）なので、補った壁を外して屋外の通路にする。
 * added = 補った外壁。直した区画の数を返す
 */
export function openUnnamedGaps(f: Floor, added: Set<string>): number {
  let n = 0;
  for (const r of f.rooms) {
    // 名前の無い区画か、補った外壁に接する 1㎡ 未満のくぼみ（斜めの壁の外側など）
    const nook = Math.abs(r.polygon.reduce((s, p, i) => s + p.x * r.polygon[(i + 1) % r.polygon.length].y - r.polygon[(i + 1) % r.polygon.length].x * p.y, 0)) / 2 < 1e6;
    if (!nook && (r.type !== 'other' || !/^室\d*$/.test(r.name))) continue;
    const c = { x: r.polygon.reduce((s, p) => s + p.x, 0) / r.polygon.length, y: r.polygon.reduce((s, p) => s + p.y, 0) / r.polygon.length };
    const edge = f.walls.filter((w) => added.has(w.id) && ((m) => r.polygon.some((p, i) => segDistTo(m, p, r.polygon[(i + 1) % r.polygon.length]) < 200))({ x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 }));
    // 向かい合う 2 辺とも、補っただけの壁
    if (nook ? !edge.length : edge.length < 2 || !edge.some((p) => edge.some((q) => p !== q && ((p.a.x + p.b.x) / 2 - c.x) * ((q.a.x + q.b.x) / 2 - c.x) + ((p.a.y + p.b.y) / 2 - c.y) * ((q.a.y + q.b.y) / 2 - c.y) < 0))) continue;
    for (const w of edge) {
      f.walls.splice(f.walls.indexOf(w), 1);
      f.openings = f.openings.filter((o) => o.wallId !== w.id);
    }
    r.type = 'porch';
    r.name = 'アプローチ';
    n++;
  }
  return n;
}

function segDistTo(p: Vec2, a: Vec2, b: Vec2): number {
  const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / L2));
  return Math.hypot(a.x + (b.x - a.x) * t - p.x, a.y + (b.y - a.y) * t - p.y);
}

/** 壁の帯の中の、塗りだけの柱（90〜130mm の四角）の区間 */
function squaresOn(w: Wall, segs: readonly Seg[]): [number, number][] {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const at = (p: Vec2) => ({ t: (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, s: (p.y - w.a.y) * u.x - (p.x - w.a.x) * u.y });
  const ln = segs.filter((s) => s.source === 'fill').map((s) => [at(s.a), at(s.b)] as const).filter(([a, b]) => Math.abs(a.s) < w.thickness && Math.abs(b.s) < w.thickness && Math.abs(a.t - b.t) < 3 && Math.abs(a.s - b.s) >= 85 && Math.abs(a.s - b.s) <= 135).map(([a]) => a.t).sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (const p of ln) {
    const q = ln.find((k) => k - p >= 85 && k - p <= 135);
    if (q != null) out.push([p, q]);
  }
  return out;
}
