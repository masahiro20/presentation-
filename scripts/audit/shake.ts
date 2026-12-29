/**
 * 揺さぶりテスト: 同じ図面を 90 度回す・左右反転・70% に縮小・1 度傾けて読ませ、元の読みと比べる。
 *
 * PDF は書き換えず、pdf.js のページの座標（viewport）だけを変える。反転では、文字は裏返さず同じ場所に置く（CAD で反転した図と同じ）。
 * 読みは元の向きに戻してから比べるので、「変わった項目」は読み方が向き・大きさに左右された所だけになる。
 *
 *   READ=wallEvidence,… npx tsx scripts/audit/shakeRun.ts <控え.json> <図面.pdf>   1 件を 5 通りに読ませて控える
 *   npx tsx scripts/audit/shakeCompare.ts <控えのフォルダ>                          変わった項目の数と段
 */
import type { BuildingModel, Floor, Opening, Vec2 } from '../../src/core/types';

type Mat = [number, number, number, number, number, number];
export const SHAKES = ['rot90', 'mirror', 'small', 'tilt'] as const;
export type Shake = (typeof SHAKES)[number];
export const SHAKE_WORD: Record<Shake, string> = { rot90: '90度回す', mirror: '左右反転', small: '70%に縮小', tilt: '1度傾ける' };

const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const inv = (m: Mat): Mat => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
const on = (m: Mat, p: Vec2): Vec2 => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

/** 紙の上（左上が原点、pt）での動かし方 */
export function shakeMatrix(k: Shake, w: number, h: number): Mat {
  if (k === 'rot90') return [0, 1, -1, 0, h, 0];
  if (k === 'mirror') return [-1, 0, 0, 1, w, 0];
  if (k === 'small') return [0.7, 0, 0, 0.7, 0, 0];
  const t = Math.PI / 180;
  const [c, s] = [Math.cos(t), Math.sin(t)];
  return [c, s, -s, c, w / 2 - (c * w) / 2 + (s * h) / 2, h / 2 - (s * w) / 2 - (c * h) / 2];
}

/** 読ませる図面だけを揺さぶる pdf.js。sizes にページの元の大きさを残す */
export function shakenPdfjs(pdfjs: any, k: Shake, sizes: { w: number; h: number }[]): any {
  const wrapPage = (page: any, i: number) =>
    new Proxy(page, {
      get(t, key) {
        if (key === 'getViewport')
          return (o: { scale: number }) => {
            const v = t.getViewport(o);
            sizes[i] ??= { w: v.width / o.scale, h: v.height / o.scale };
            const transform = mul(shakeMatrix(k, v.width, v.height), v.transform);
            return Object.assign(Object.create(Object.getPrototypeOf(v)), v, { transform, ...(k === 'rot90' ? { width: v.height, height: v.width } : {}) });
          };
        if (key === 'getTextContent' && k === 'mirror')
          return async (...a: unknown[]) => {
            const tc = await t.getTextContent(...a);
            const v = t.getViewport({ scale: 1 });
            const base = mul(shakeMatrix(k, v.width, v.height), v.transform);
            const back = inv(base);
            return { ...tc, items: tc.items.map((it: any) => (typeof it.str === 'string' && it.transform ? { ...it, transform: mul(back, upright(mul(base, it.transform), it.width)) } : it)) };
          };
        const q = t[key];
        return typeof q === 'function' ? q.bind(t) : q;
      },
    });
  return new Proxy(pdfjs, {
    get(t, key) {
      if (key !== 'getDocument') return t[key];
      return (...a: unknown[]) => {
        const task = t.getDocument(...a);
        const promise = task.promise.then((doc: any) => new Proxy(doc, { get: (d, q) => (q === 'getPage' ? async (n: number) => wrapPage(await d.getPage(n), n - 1) : typeof d[q] === 'function' ? d[q].bind(d) : d[q]) }));
        return new Proxy(task, { get: (d, q) => (q === 'promise' ? promise : typeof d[q] === 'function' ? d[q].bind(d) : d[q]) });
      };
    },
  });
}

/** 裏返った文字を、同じ場所で読める向きに直す（横書きは書き出しを反対の端へ、縦向きは上下を入れ替える） */
function upright(m: Mat, width: number): Mat {
  const L = Math.hypot(m[0], m[1]) || 1;
  const u = { x: m[0] / L, y: m[1] / L };
  if (Math.abs(u.x) >= Math.abs(u.y)) return [-m[0], -m[1], m[2], m[3], m[4] + u.x * width, m[5] + u.y * width];
  return [m[0], m[1], -m[2], -m[3], m[4] + m[2] * 0.7, m[5] + m[3] * 0.7];
}

/** 比べるための、読みの控え（座標は元の紙の上の mm） */
export interface Sketch {
  mmPerPt: number;
  floors: {
    level: number;
    walls: { a: Vec2; b: Vec2 }[];
    rooms: { name: string; polygon: Vec2[] }[];
    openings: { kind: Opening['kind']; a: Vec2; b: Vec2 }[];
    stairs: { polygon: Vec2[] }[];
    items: { kind: string; at: Vec2 }[];
  }[];
}

export interface PlanOf {
  level: number;
  pageIndex?: number;
  shift: Vec2;
}

/** 読んだ家を、揺さぶる前の紙の上に戻す（po は globalThis.__DBG_PLANS で残る、図面 → 家のずらし量） */
export function sketchOf(m: BuildingModel, po: PlanOf[], k: Shake | null, sizes: { w: number; h: number }[], mm = m.report!.mmPerPt): Sketch {
  return {
    mmPerPt: mm * (k === 'small' ? 0.7 : 1),
    floors: m.floors.flatMap((f: Floor) => {
      const p = po.find((q) => q.level === f.level);
      if (!p) return [];
      const size = sizes[p.pageIndex ?? 0] ?? sizes.find(Boolean);
      const M: Mat = k && size ? inv(shakeMatrix(k, size.w, size.h)) : [1, 0, 0, 1, 0, 0];
      const mm0 = mm * (k === 'small' ? 0.7 : 1);
      const at = (q: Vec2): Vec2 => {
        const r = on(M, { x: (q.x - p.shift.x) / mm, y: (q.y - p.shift.y) / mm });
        return { x: r.x * mm0, y: r.y * mm0 };
      };
      const wall = new Map(f.walls.map((w) => [w.id, w]));
      return [
        {
          level: f.level,
          walls: f.walls.map((w) => ({ a: at(w.a), b: at(w.b) })),
          rooms: f.rooms.map((r) => ({ name: r.name, polygon: r.polygon.map(at) })),
          openings: f.openings.flatMap((o) => {
            const w = wall.get(o.wallId);
            if (!w) return [];
            const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
            const q = (t: number) => at({ x: w.a.x + ((w.b.x - w.a.x) * t) / L, y: w.a.y + ((w.b.y - w.a.y) * t) / L });
            return [{ kind: o.kind, a: q(o.t0), b: q(o.t1) }];
          }),
          stairs: f.stairs.map((s) => ({ polygon: [{ x: s.minX, y: s.minY }, { x: s.maxX, y: s.minY }, { x: s.maxX, y: s.maxY }, { x: s.minX, y: s.maxY }].map(at) })),
          items: (f.planItems ?? []).filter((i) => ['toilet', 'bath', 'washstand', 'kitchen', 'washer'].includes(i.kind)).map((i) => ({ kind: i.kind, at: at({ x: i.x, y: i.y }) })),
        },
      ];
    }),
  };
}

export type Stage = '階' | '縮尺' | '壁' | '窓・戸' | '部屋の境' | '部屋の名前' | '階段' | '設備';
export interface Change {
  level: number;
  what: '階' | '部屋' | '戸' | '窓' | '階段' | '設備';
  /** 無くなった・変わった = lost、増えた = extra */
  how: 'lost' | 'extra';
  stage: Stage;
  name: string;
  at: Vec2;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Vec2, b: Vec2) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const inPoly = (p: Vec2, poly: Vec2[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i].y > p.y !== poly[j].y > p.y && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
  return c;
};
const box = (ps: Vec2[]) => ({ x0: Math.min(...ps.map((p) => p.x)), x1: Math.max(...ps.map((p) => p.x)), y0: Math.min(...ps.map((p) => p.y)), y1: Math.max(...ps.map((p) => p.y)) });

/** 2 つの多角形の重なり（IoU）。100mm の升目で数える */
export function iou(a: Vec2[], b: Vec2[]): number {
  const [p, q] = [box(a), box(b)];
  if (p.x0 > q.x1 || q.x0 > p.x1 || p.y0 > q.y1 || q.y0 > p.y1) return 0;
  let both = 0;
  let any = 0;
  for (let x = Math.min(p.x0, q.x0) + 50; x < Math.max(p.x1, q.x1); x += 100)
    for (let y = Math.min(p.y0, q.y0) + 50; y < Math.max(p.y1, q.y1); y += 100) {
      const [i, j] = [inPoly({ x, y }, a), inPoly({ x, y }, b)];
      if (i && j) both++;
      if (i || j) any++;
    }
  return any ? both / any : 0;
}

/** 点が、壁のどれかの上にあるか */
const onWall = (p: Vec2, walls: { a: Vec2; b: Vec2 }[], tol = 130) =>
  walls.some((w) => {
    const L = dist(w.a, w.b) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
    return t > -tol && t < L + tol && Math.abs(-(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x) < tol;
  });
/** 輪・線の上で、片方だけに壁のある長さ（mm） */
function wallDiff(line: [Vec2, Vec2][], a: Sketch['floors'][number], b: Sketch['floors'][number]): number {
  let d = 0;
  for (const [p, q] of line) {
    const n = Math.max(1, Math.round(dist(p, q) / 100));
    for (let i = 0; i < n; i++) {
      const c = { x: p.x + ((q.x - p.x) * (i + 0.5)) / n, y: p.y + ((q.y - p.y) * (i + 0.5)) / n };
      if (onWall(c, a.walls) !== onWall(c, b.walls)) d += dist(p, q) / n;
    }
  }
  return d;
}
const ring = (poly: Vec2[]) => poly.map((p, i) => [p, poly[(i + 1) % poly.length]] as [Vec2, Vec2]);

/** b の階を、a の壁の並びに重なる位置へずらす。組み立てを何通りか試した図面では、ずらし量の記録が採られた組み立てのものとは限らないため */
function aligned(a: Sketch['floors'][number], b: Sketch['floors'][number]): Sketch['floors'][number] {
  const best = (k: 'x' | 'y') => {
    const o = k === 'x' ? 'y' : 'x';
    const lines = (ws: typeof a.walls) => ws.filter((w) => Math.abs(w.a[k] - w.b[k]) < Math.abs(w.a[o] - w.b[o]) * 0.05).map((w) => ({ at: (w.a[k] + w.b[k]) / 2, len: Math.abs(w.a[o] - w.b[o]) }));
    const [p, q] = [lines(a.walls), lines(b.walls)];
    const score = (d: number) => p.reduce((n, l) => n + Math.max(0, ...q.filter((m) => Math.abs(m.at - l.at - d) < 60).map((m) => Math.min(m.len, l.len))), 0);
    const all = [...new Set(p.flatMap((l) => q.map((m) => Math.round((m.at - l.at) / 10) * 10)))].map((d) => ({ d, v: score(d) })).sort((x, y) => y.v - x.v)[0];
    return all && score(0) < all.v * 0.6 ? all.d : 0;
  };
  const d = { x: best('x'), y: best('y') };
  if (!d.x && !d.y) return b;
  const mv = (p: Vec2): Vec2 => ({ x: p.x - d.x, y: p.y - d.y });
  return {
    level: b.level,
    walls: b.walls.map((w) => ({ a: mv(w.a), b: mv(w.b) })),
    rooms: b.rooms.map((r) => ({ ...r, polygon: r.polygon.map(mv) })),
    openings: b.openings.map((o) => ({ ...o, a: mv(o.a), b: mv(o.b) })),
    stairs: b.stairs.map((q) => ({ polygon: q.polygon.map(mv) })),
    items: b.items.map((i) => ({ ...i, at: mv(i.at) })),
  };
}

/** 元の読み a と、揺さぶった読み b の違い。原因の段は、手前から見て最初に食い違う所（階 → 縮尺 → 壁 → 窓・戸 → 部屋 → 名前） */
export function compareSketch(a: Sketch, b: Sketch): Change[] {
  const same = compareOnce(a, b);
  // 横倒しの紙は、読み取りの側で起こしてから読む（pageFrame.ts の uprightPage）ことがある。そのときは戻し過ぎているので、もう一度倒して比べる
  if (same.length < countSketch(a) * 0.5) return same;
  const turned = compareOnce(a, turn(b));
  const best = turned.length < same.length ? turned : same;
  // 中身は合っているのに、階の順番か、階ごとの紙の向きだけが違うとき: その階の違いは全部「階」の段のせい
  for (const f of a.floors) {
    const mine = best.filter((c) => c.level === f.level);
    const one: Sketch = { mmPerPt: a.mmPerPt, floors: [f] };
    const n = countSketch(one);
    if (mine.length < n * 0.5) continue;
    const fits = [b, turn(b)].some((t) => t.floors.some((g) => compareOnce(one, { mmPerPt: b.mmPerPt, floors: [{ ...g, level: f.level }] }).length < n * 0.3));
    if (fits) for (const c of mine) c.stage = '階';
  }
  return best;
}

const turn = (s: Sketch): Sketch => {
  const t = (p: Vec2): Vec2 => ({ x: -p.y, y: p.x });
  return {
    ...s,
    floors: s.floors.map((f) => ({
      level: f.level,
      walls: f.walls.map((w) => ({ a: t(w.a), b: t(w.b) })),
      rooms: f.rooms.map((r) => ({ ...r, polygon: r.polygon.map(t) })),
      openings: f.openings.map((o) => ({ ...o, a: t(o.a), b: t(o.b) })),
      stairs: f.stairs.map((q) => ({ polygon: q.polygon.map(t) })),
      items: f.items.map((i) => ({ ...i, at: t(i.at) })),
    })),
  };
};

function compareOnce(a: Sketch, b: Sketch): Change[] {
  const out: Change[] = [];
  const scaleOff = Math.abs(a.mmPerPt / b.mmPerPt - 1) > 0.01;
  for (const fa of a.floors) {
    const fb0 = b.floors.find((f) => f.level === fa.level);
    const fb = fb0 && aligned(fa, fb0);
    if (!fb) {
      for (const [what, n] of [['部屋', fa.rooms.length], ['戸', fa.openings.filter((o) => o.kind !== 'window').length], ['窓', fa.openings.filter((o) => o.kind === 'window').length], ['階段', fa.stairs.length], ['設備', fa.items.length]] as const)
        for (let i = 0; i < n; i++) out.push({ level: fa.level, what, how: 'lost', stage: '階', name: '', at: { x: 0, y: 0 } });
      continue;
    }
    const add = (what: Change['what'], how: Change['how'], stage: Stage, name: string, at: Vec2) => out.push({ level: fa.level, what, how, stage: scaleOff ? '縮尺' : stage, name, at });
    // 窓・戸
    const same = (o: (typeof fa.openings)[number], q: (typeof fa.openings)[number]) => o.kind === q.kind && dist(mid(o.a, o.b), mid(q.a, q.b)) < 200 && Math.abs(dist(o.a, o.b) - dist(q.a, q.b)) < Math.max(150, dist(o.a, o.b) * 0.15);
    const moved: Vec2[] = [];
    const pair = (x: typeof fa.openings, y: typeof fa.openings, how: Change['how']) => {
      for (const o of x) {
        if (o.kind === 'open' || y.some((q) => same(o, q))) continue;
        const c = mid(o.a, o.b);
        moved.push(c);
        const k = 400 / (dist(o.a, o.b) || 1);
        const wide: [Vec2, Vec2] = [{ x: o.a.x + (o.a.x - o.b.x) * k, y: o.a.y + (o.a.y - o.b.y) * k }, { x: o.b.x + (o.b.x - o.a.x) * k, y: o.b.y + (o.b.y - o.a.y) * k }];
        add(o.kind === 'window' ? '窓' : '戸', how, wallDiff([wide], fa, fb) > 250 ? '壁' : '窓・戸', o.kind, c);
      }
    };
    pair(fa.openings, fb.openings, 'lost');
    pair(fb.openings, fa.openings, 'extra');
    // 部屋
    const rooms = (x: typeof fa.rooms, y: typeof fa.rooms, how: Change['how']) => {
      for (const r of x) {
        const best = y.map((q) => ({ q, v: iou(r.polygon, q.polygon) })).sort((p, q) => q.v - p.v)[0];
        const good = !!best && best.v >= 0.8;
        if (good && (best.q.name === r.name || how === 'extra')) continue;
        const b0 = box(r.polygon);
        const at = { x: (b0.x0 + b0.x1) / 2, y: (b0.y0 + b0.y1) / 2 };
        const near = moved.some((p) => ring(r.polygon).some((e) => onWall(p, [{ a: e[0], b: e[1] }], 200)));
        add('部屋', how, good ? '部屋の名前' : wallDiff(ring(r.polygon), fa, fb) > 450 ? '壁' : near ? '窓・戸' : '部屋の境', r.name, at);
      }
    };
    rooms(fa.rooms, fb.rooms, 'lost');
    rooms(fb.rooms, fa.rooms, 'extra');
    // 階段・設備
    for (const [x, y, how] of [[fa, fb, 'lost'], [fb, fa, 'extra']] as const) {
      for (const s of x.stairs) if (!y.stairs.some((q) => iou(s.polygon, q.polygon) >= 0.75)) add('階段', how, '階段', '', s.polygon[0]);
      for (const i of x.items) if (!y.items.some((q) => q.kind === i.kind && dist(q.at, i.at) < 500)) add('設備', how, '設備', i.kind, i.at);
    }
  }
  return out;
}

/** 元の読みの項目の数（階・部屋・戸・窓・階段・設備） */
export const countSketch = (a: Sketch) => a.floors.reduce((n, f) => n + f.rooms.length + f.openings.filter((o) => o.kind !== 'open').length + f.stairs.length + f.items.length, 0);

/** 1 件を、元のまま（k = null）か揺さぶって読む */
export async function readShaken(parse: (pdfjs: any) => Promise<BuildingModel>, pdfjs: any, k: Shake | null): Promise<Sketch> {
  const G = globalThis as { __DBG_PLANS?: boolean; __DBG_PLANOF?: PlanOf[] };
  const [was, log] = [G.__DBG_PLANS, console.log];
  G.__DBG_PLANS = true;
  G.__DBG_PLANOF = [];
  console.log = () => {};
  try {
    const sizes: { w: number; h: number }[] = [];
    const m = await parse(k ? shakenPdfjs(pdfjs, k, sizes) : pdfjs);
    return sketchOf(m, G.__DBG_PLANOF ?? [], k, sizes);
  } finally {
    G.__DBG_PLANS = was;
    console.log = log;
  }
}
