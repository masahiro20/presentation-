/**
 * 図面に描かれた天井の凹凸（カーテンBOX・ロールスクリーン用の折上げ・折上げ天井・折上げ天井+間接照明）を読む。
 *
 * 描き方: 天井の線は平面図では破線。
 *  - 帯: 壁の面から 90〜260mm の所を、壁と平行に走る破線。「カーテンBOX」「折上げ天井+間接照明」の文字がすぐ脇にある。
 *    部屋の角で折れて次の壁へ続くこともある（折れた先も同じ帯）。
 *  - 四角: 破線の四角の中・線の上を「折上げ天井」の引出線が指す（ダクトレール部など）。
 * 文字と破線の両方がある所だけを読む。戸口の幅だけの「カーテンBOX」（壁の厚みの中）は、天井でなく垂れ壁の中の納まりなので読まない。
 *
 * globalThis.__NO_CEILING_MARKS = true で読まない（元の動き）
 */
import type { CeilingRecess, Room, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { normNote, type NoteText } from './heightNotes';
import { leaderTips, mergeAxisLines, type MarkText } from './shelfMarks';

type Seg = { a: Vec2; b: Vec2 };
type Line = { o: 'h' | 'v'; c: number; lo: number; hi: number };

/** 文字に高さが無いときの、天井の面からの上がり寸法（カーテンBOX・折上げの標準の深さ。mm） */
export const RECESS_DEPTH = 150;

export interface CeilingMark {
  kind: 'curtain' | 'raised';
  /** 文字が間接照明を言っている */
  light: boolean;
}
export function parseRecessMark(str: string): CeilingMark | null {
  const s = normNote(str).replace(/\s+/g, '').replace(/^[▽▼△]/, '');
  if (s.length > 34) return null;
  const light = /間接照明/.test(s);
  if (/カーテン(BOX|ボックス)/i.test(s)) return { kind: 'curtain', light };
  if (/折(り)?上げ(天井)?/.test(s) && !/勾配/.test(s)) return { kind: 'raised', light };
  return null;
}

/** 部屋の辺（壁の面から離れた所にある部屋の辺ではなく、内法の壁の面）: 壁の芯 ± 厚み/2 */
function wallFaces(walls: Wall[]): Line[] {
  const out: Line[] = [];
  for (const w of walls) {
    if (w.topMm != null) continue;
    const h = Math.abs(w.a.y - w.b.y) < 20;
    const v = Math.abs(w.a.x - w.b.x) < 20;
    if (h === v) continue;
    const c = h ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2;
    const [p, q] = h ? [w.a.x, w.b.x] : [w.a.y, w.b.y];
    for (const s of [-1, 1]) out.push({ o: h ? 'h' : 'v', c: c + (s * w.thickness) / 2, lo: Math.min(p, q) - w.thickness / 2, hi: Math.max(p, q) + w.thickness / 2 });
  }
  return out;
}

/**
 * 破線 l が帯の縁なら、その壁側の面までの四角。壁の面が、線の 7 割以上に沿って 90〜260mm の所にあること
 */
function stripOf(l: Line, faces: Line[]): { c: number; lo: number; hi: number } | null {
  let best: { c: number; d: number; cover: number } | null = null;
  for (const s of [-1, 1]) {
    const near = faces.filter((f) => f.o === l.o && (f.c - l.c) * s >= 85 && (f.c - l.c) * s <= 265 && Math.min(f.hi, l.hi) - Math.max(f.lo, l.lo) > 100);
    if (!near.length) continue;
    // 壁は柱・窓で切れているので、同じ通りの壁を足す
    for (const n of near) {
      const cover = near.filter((f) => Math.abs(f.c - n.c) < 30).reduce((t, f) => t + Math.min(f.hi, l.hi) - Math.max(f.lo, l.lo), 0) / (l.hi - l.lo);
      const d = Math.abs(n.c - l.c);
      if (cover >= 0.7 && (!best || d < best.d)) best = { c: n.c, d, cover };
    }
  }
  return best && { c: best.c, lo: l.lo, hi: l.hi };
}

/** 帯が壁の厚みの中（戸口の幅だけのカーテンBOX。垂れ壁の中の納まり） */
const inWall = (l: Line, c: number, walls: Wall[]) =>
  walls.some((w) => {
    const h = Math.abs(w.a.y - w.b.y) < 20;
    if (h !== (l.o === 'h')) return false;
    const wc = h ? (w.a.y + w.b.y) / 2 : (w.a.x + w.b.x) / 2;
    const [p, q] = h ? [w.a.x, w.b.x] : [w.a.y, w.b.y];
    const m = (l.lo + l.hi) / 2;
    return Math.abs((l.c + c) / 2 - wc) < w.thickness / 2 && m > Math.min(p, q) && m < Math.max(p, q);
  });

const rectOf = (l: Line, c: number) => {
  const [a, b] = [Math.min(l.c, c), Math.max(l.c, c)];
  return l.o === 'h' ? { minX: l.lo, maxX: l.hi, minY: a, maxY: b } : { minX: a, maxX: b, minY: l.lo, maxY: l.hi };
};
type Box = ReturnType<typeof rectOf>;

/** 破線の切れ端だけを、縦横の線につなぐ（実線の家具・サッシの線は除く）: 短い切れ端が、すき間をあけて並んだもの */
export function dashedLines(segs: Seg[]): Line[] {
  const rows = new Map<string, { o: 'h' | 'v'; c: number; lo: number; hi: number }[]>();
  for (const s of segs) {
    const dx = Math.abs(s.a.x - s.b.x);
    const dy = Math.abs(s.a.y - s.b.y);
    const o = dy <= 1.5 && dx >= 15 ? 'h' : dx <= 1.5 && dy >= 15 ? 'v' : null;
    if (!o || Math.max(dx, dy) > 230) continue;
    const c = o === 'h' ? (s.a.y + s.b.y) / 2 : (s.a.x + s.b.x) / 2;
    const [p, q] = o === 'h' ? [s.a.x, s.b.x] : [s.a.y, s.b.y];
    const k = `${o}${Math.round(c / 4)}`;
    const r = { o, c, lo: Math.min(p, q), hi: Math.max(p, q) } as const;
    const list = rows.get(k);
    if (list) list.push(r);
    else rows.set(k, [r]);
  }
  const out: Line[] = [];
  for (const list of rows.values()) {
    list.sort((a, b) => a.lo - b.lo);
    let run: typeof list = [];
    const flush = () => {
      const gaps = run.slice(1).map((r, i) => r.lo - run[i].hi).filter((g) => g > 5);
      const lens = run.map((r) => r.hi - r.lo).sort((a, b) => a - b);
      const med = lens[lens.length >> 1];
      // 同じ長さの切れ端が 4 本以上、すき間をあけて並ぶ = 破線（一点鎖線は長い線と点なので外れる）
      if (gaps.length >= 3 && lens.filter((v) => Math.abs(v - med) < med * 0.35).length >= run.length * 0.7) out.push({ o: run[0].o, c: run[0].c, lo: run[0].lo, hi: Math.max(...run.map((r) => r.hi)) });
      run = [];
    };
    for (const r of list) {
      const hi = run.length ? Math.max(...run.map((q) => q.hi)) : 0;
      if (run.length && r.lo - hi > 160) flush();
      run.push(r);
    }
    flush();
  }
  // 1 本の線が 2 つの丸めの行に分かれたものをまとめる
  return out.sort((a, b) => a.c - b.c || a.lo - b.lo).filter((l, i, all) => !all.slice(0, i).some((q) => q.o === l.o && Math.abs(q.c - l.c) < 6 && q.lo <= l.lo + 60 && q.hi >= l.hi - 60));
}

export function readCeilingMarks(texts: (NoteText & { angle?: number })[], segs: Seg[], rooms: Room[], walls: Wall[], level: number): { recesses: CeilingRecess[]; trace: string[] } {
  const trace: string[] = [];
  const recesses: CeilingRecess[] = [];
  if ((globalThis as { __NO_CEILING_MARKS?: boolean }).__NO_CEILING_MARKS) return { recesses, trace };
  const marks = texts.map((t) => ({ t, m: parseRecessMark(t.str) })).filter((x): x is { t: MarkText & NoteText; m: CeilingMark } => !!x.m);
  if (!marks.length) return { recesses, trace };
  const dashes = dashedLines(segs);
  const faces = wallFaces(walls);
  const solid = mergeAxisLines(segs);
  const inside = (r: Room) => r.type !== 'void' && r.type !== 'stairs' && !OUTDOOR_TYPES.includes(r.type);
  const add = (b: Box, t: NoteText, m: CeilingMark, depth: number, how: string, light = m.light): boolean => {
    const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    // 帯が 2 部屋にまたがる（玄関からホールへ続く折上げ）ときは、部屋ごとに分ける（天井の面は部屋ごとに張る）
    const alongX = b.maxX - b.minX >= b.maxY - b.minY;
    const [lo, hi] = alongX ? [b.minX, b.maxX] : [b.minY, b.maxY];
    const roomAtU = (u: number) => rooms.find((r) => inside(r) && pointInPolygon(alongX ? { x: u, y: c.y } : { x: c.x, y: u }, r.polygon));
    const runs: { r: Room; a: number; b: number }[] = [];
    for (let u = lo + 10; u < hi; u += 20) {
      const r = roomAtU(u);
      const last = runs[runs.length - 1];
      if (!r) continue;
      if (last && last.r === r && u - last.b < 200) last.b = u;
      else runs.push({ r, a: u, b: u });
    }
    if (!runs.length) return false;
    runs[0].a = lo;
    runs[runs.length - 1].b = hi;
    if (runs.length > 1) {
      for (const [i, q] of runs.entries()) if (i) runs[i - 1].b = q.a = (runs[i - 1].b + q.a) / 2;
      let ok = false;
      for (const q of runs) if (q.b - q.a >= 150) ok = add(alongX ? { ...b, minX: q.a, maxX: q.b } : { ...b, minY: q.a, maxY: q.b }, t, m, depth, how, light) || ok;
      return ok;
    }
    const room = runs[0].r;
    const old = recesses.find((r) => Math.min(r.maxX, b.maxX) - Math.max(r.minX, b.minX) > (b.maxX - b.minX) * 0.7 && Math.min(r.maxY, b.maxY) - Math.max(r.minY, b.minY) > (b.maxY - b.minY) * 0.7);
    if (old) {
      if (light) old.light = true;
      return true;
    }
    const R = Math.round;
    recesses.push({ id: `cr${level}_${recesses.length + 1}`, minX: R(b.minX), minY: R(b.minY), maxX: R(b.maxX), maxY: R(b.maxY), depth, ...(light ? { light: true } : {}), text: normNote(t.str) });
    trace.push(`${level}F ${room.name}: 「${normNote(t.str)}」${how} ${R(b.maxX - b.minX)}×${R(b.maxY - b.minY)}`);
    return true;
  };
  for (const { t, m } of marks) {
    // 高さの文字（「埋込BOX H150」「H=150」）が近くにあればその値
    const h = texts.map((q) => ({ q, v: /(?:BOX|折上げ|^)\s*H[=:]?(\d{2,3})(?!\d)/i.exec(normNote(q.str)) })).filter((x) => x.v && Math.hypot(x.q.x - t.x, x.q.y - t.y) < 1600);
    const own = /H[=:]?(\d{2,3})(?!\d)/i.exec(normNote(t.str));
    const hv = Number(own?.[1] ?? h[0]?.v?.[1] ?? 0);
    const depth = hv >= 50 && hv <= 400 ? hv : RECESS_DEPTH;
    const half = (normNote(t.str).length * t.size * 0.62) / 2;
    const vert = Math.abs(Math.sin(t.angle ?? 0)) > 0.7;
    const tips = leaderTips(t, segs);
    /** 文字（文字の幅を見込む）か引出線の先から線までの離れ */
    const distTo = (l: Line, p: Vec2, pad0: number) => {
      const [u, v] = l.o === 'h' ? [p.x, p.y] : [p.y, p.x];
      const pad = vert === (l.o === 'v') ? pad0 : 0;
      return Math.hypot(Math.max(l.lo - u - pad, 0, u - pad - l.hi), l.c - v);
    };
    // 引出線の先の線が先。無ければ文字のすぐ脇（文字 3 つぶんまで）の線
    const long = dashes.filter((l) => l.hi - l.lo >= 500);
    const near = [
      ...long.map((l) => ({ l, d: Math.min(Infinity, ...tips.map((p) => distTo(l, p, 0))) })).filter((x) => x.d <= 120),
      ...long.map((l) => ({ l, d: 1000 + distTo(l, t, half) })).filter((x) => x.d <= 1000 + t.size * 3),
    ]
      .sort((a, b) => a.d - b.d)
      .map((x) => x.l);
    // 四角（ダクトレール部など）: 引出線の先を囲む、線の四角（幅 80〜600・長さ 600 以上）
    if (m.kind === 'raised' && tips.length) {
      const box = recessBox(tips[tips.length - 1], [...dashes, ...solid]);
      if (box && add(box, t, m, depth, '四角')) continue;
    }
    const start = near.map((l) => ({ l, s: stripOf(l, faces) })).find((x) => x.s && inRoom(x.l, x.s.c, rooms) && !inWall(x.l, x.s.c, walls));
    if (!start) {
      trace.push(`${level}F 「${normNote(t.str)}」: 帯・四角の破線が見つからない`);
      continue;
    }
    const seen = new Set<Line>();
    const queue: Line[] = [start.l];
    while (queue.length && seen.size < 8) {
      const l = queue.shift()!;
      if (seen.has(l)) continue;
      seen.add(l);
      const s = stripOf(l, faces);
      if (!s || !inRoom(l, s.c, rooms) || inWall(l, s.c, walls)) continue;
      // 帯の端は、破線の端から直角の壁の面まで（100〜260mm の残りは、次の帯との角）
      const e = { ...l };
      for (const f of faces) {
        if (f.o === l.o || f.lo > Math.max(l.c, s.c) - 20 || f.hi < Math.min(l.c, s.c) + 20) continue;
        if (f.c < e.lo && e.lo - f.c <= 265) e.lo = f.c;
        if (f.c > e.hi && f.c - e.hi <= 265) e.hi = f.c;
      }
      add(rectOf(e, s.c), t, m, depth, '帯');
      for (const n of dashes) if (n.o !== l.o && !seen.has(n) && n.hi - n.lo >= 300 && [n.lo, n.hi].some((q) => Math.abs(q - l.c) < 60) && [l.lo, l.hi].some((q) => Math.abs(q - n.c) < 60)) queue.push(n);
    }
  }
  return { recesses, trace };
}

/** 帯が部屋の中（壁の中の戸口の幅ではない） */
function inRoom(l: Line, c: number, rooms: Room[]): boolean {
  const mid = (l.c + c) / 2;
  let n = 0;
  for (let i = 0; i < 5; i++) {
    const u = l.lo + ((l.hi - l.lo) * (i + 0.5)) / 5;
    const p = l.o === 'h' ? { x: u, y: mid } : { x: mid, y: u };
    if (rooms.some((r) => pointInPolygon(p, r.polygon))) n++;
  }
  return n >= 3;
}

function recessBox(p: Vec2, lines: Line[]): Box | null {
  let best: Box | null = null;
  const side = (o: 'h' | 'v', at: number, cross: number, sg: number) =>
    lines.filter((l) => l.o === o && l.lo <= cross + 5 && l.hi >= cross - 5 && (l.c - at) * sg > 15 && (l.c - at) * sg < 3000).sort((a, b) => Math.abs(a.c - at) - Math.abs(b.c - at)).slice(0, 3);
  for (const x0 of side('v', p.x, p.y, -1)) for (const x1 of side('v', p.x, p.y, 1)) for (const y0 of side('h', p.y, p.x, -1)) for (const y1 of side('h', p.y, p.x, 1)) {
    const b = { minX: x0.c, maxX: x1.c, minY: y0.c, maxY: y1.c };
    const [w, h] = [b.maxX - b.minX, b.maxY - b.minY];
    if (Math.min(w, h) < 80 || Math.min(w, h) > 600 || Math.max(w, h) < 600) continue;
    const fits = (l: Line, lo: number, hi: number) => Math.abs(l.lo - lo) < 40 && Math.abs(l.hi - hi) < 40;
    if (!fits(x0, b.minY, b.maxY) || !fits(x1, b.minY, b.maxY) || !fits(y0, b.minX, b.maxX) || !fits(y1, b.minX, b.maxX)) continue;
    if (!best || w * h < (best.maxX - best.minX) * (best.maxY - best.minY)) best = b;
  }
  return best;
}
