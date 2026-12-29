/**
 * 壁も戸も無い部屋の境を、床の手がかりで引き直す（読み方のスイッチ boundaryByFloor）。
 *
 * 1. 床の高さの数字（FL-150 と FL±0 など）が違う 2 室の境に壁が無いとき、その間にある框の線（2 本の実線。折れ線・斜めも）で切り直す
 * 2. 壁も戸も床の手がかりも無い境は、部屋の境ではない:
 *    - 名前の書いていない推定の区画が、名前のある部屋と壁無し（または素通しの開口だけ）でつながる → その部屋の一部
 *    - 床の上に張り出した「ロフト」の字、家具の枠の中に書いた字（玄関収納 1600 カウンタータイプ など）だけの区画 → その部屋の一部
 * 手がかりの無い境（框の線が見つからない等）は今の引き方のまま。
 */
import type { Opening, Room, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { interiorPoint, pointInPolygon, polygonArea, removeCollinear } from '../core/geometry';
import { mergeCollinear } from './entranceFrame';
import { parseLevelMark } from './heightNotes';
import { connectionAcross, sharedEdges } from './tatamiCheck';

const len = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const signed = (p: Vec2[]) => p.reduce((s, a, i) => s + a.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * a.y, 0) / 2;
const m2 = (p: Vec2[]) => Math.round(Math.abs(polygonArea(p)) / 1e4) / 100;
const trace = (s: string) => (globalThis as { __cueTrace?: string[] }).__cueTrace?.push(s);

/** 辺を共有する 2 つの多角形をつなぐ。穴ができる・つながらないときは null */
export function joinPolys(a0: Vec2[], b0: Vec2[], tol = 20): Vec2[] | null {
  const ccw = (p: Vec2[]) => (signed(p) < 0 ? [...p].reverse() : [...p]);
  const a = ccw(a0);
  const onto = (p: Vec2, poly: Vec2[]): Vec2 => {
    const v = poly.find((q) => len(p, q) <= tol);
    if (v) return v;
    for (let i = 0; i < poly.length; i++) {
      const [s, e] = [poly[i], poly[(i + 1) % poly.length]];
      const L = len(s, e) || 1;
      const t = ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / L;
      const q = { x: s.x + ((e.x - s.x) * t) / L, y: s.y + ((e.y - s.y) * t) / L };
      if (t > 0 && t < L && len(p, q) <= tol) return q;
    }
    return p;
  };
  const b = ccw(b0).map((p) => onto(p, a));
  const cut = (poly: Vec2[], by: Vec2[]) =>
    poly.flatMap((s, i) => {
      const e = poly[(i + 1) % poly.length];
      const L = len(s, e);
      if (L < 1) return [];
      const ts = by
        .map((p) => ({ p, t: ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / L, o: Math.abs((p.x - s.x) * (e.y - s.y) - (p.y - s.y) * (e.x - s.x)) / L }))
        .filter((q) => q.o <= tol && q.t > 1 && q.t < L - 1)
        .sort((x, y) => x.t - y.t)
        .map((q) => q.p);
      const pts = [s, ...ts, e];
      return pts.slice(1).map((q, k) => [pts[k], q] as [Vec2, Vec2]);
    });
  let ea = cut(a, b);
  let eb = cut(b, a);
  const same = (p: Vec2, q: Vec2) => len(p, q) <= 1.5;
  const before = ea.length;
  const gone = ea.filter((x) => eb.some((y) => same(x[0], y[1]) && same(x[1], y[0])));
  ea = ea.filter((x) => !gone.includes(x));
  eb = eb.filter((y) => !gone.some((x) => same(x[0], y[1]) && same(x[1], y[0])));
  if (ea.length === before) return null;
  const rest = [...ea, ...eb];
  const out: Vec2[] = [];
  let cur = rest.shift();
  const start = cur?.[0];
  while (cur && start) {
    out.push(cur[0]);
    if (same(cur[1], start)) break;
    const end: Vec2 = cur[1];
    const k = rest.findIndex((x) => same(x[0], end));
    if (k < 0) return null;
    cur = rest.splice(k, 1)[0];
  }
  return rest.length ? null : removeCollinear(out, 2);
}

/** 多角形を、両端が縁に届く折れ線で 2 つに切る。端は線の向きに reach まで延ばす */
export function splitPoly(poly: Vec2[], path: Vec2[], reach = 260): [Vec2[], Vec2[]] | null {
  const hit = (from: Vec2, to: Vec2): { i: number; p: Vec2 } | null => {
    const L = len(from, to) || 1;
    const u = { x: (to.x - from.x) / L, y: (to.y - from.y) / L };
    let best: { i: number; p: Vec2; t: number } | null = null;
    for (let i = 0; i < poly.length; i++) {
      const [s, e] = [poly[i], poly[(i + 1) % poly.length]];
      const d = { x: e.x - s.x, y: e.y - s.y };
      const k = u.x * d.y - u.y * d.x;
      if (Math.abs(k) < 1e-6) continue;
      const t = ((s.x - from.x) * d.y - (s.y - from.y) * d.x) / k;
      const v = ((s.x - from.x) * u.y - (s.y - from.y) * u.x) / k;
      if (v < -1e-6 || v > 1 + 1e-6 || t < 1 || Math.abs(t - L) > reach) continue;
      if (!best || t < best.t) best = { i, p: { x: from.x + u.x * t, y: from.y + u.y * t }, t };
    }
    return best;
  };
  const n = path.length;
  const p0 = hit(path[1], path[0]);
  const p1 = hit(path[n - 2], path[n - 1]);
  if (!p0 || !p1 || p0.i === p1.i) return null;
  const mid = path.slice(1, -1);
  if (mid.some((p) => !pointInPolygon(p, poly))) return null;
  const walk = (from: number, to: number) => {
    const out: Vec2[] = [];
    for (let k = (from + 1) % poly.length; ; k = (k + 1) % poly.length) {
      out.push(poly[k]);
      if (k === to) return out;
    }
  };
  return [removeCollinear([p0.p, ...mid, p1.p, ...walk(p1.i, p0.i)], 2), removeCollinear([p1.p, ...[...mid].reverse(), p0.p, ...walk(p0.i, p1.i)], 2)];
}

type Segs = readonly { a: Vec2; b: Vec2; source?: string; dashed?: boolean }[];
type Texts = readonly { str: string; x: number; y: number }[];

/** 框の線: 5〜130mm あけて並ぶ 2 本の実線（芯の線で返す） */
function frameLines(segs: Segs, inside: (p: Vec2) => boolean): { a: Vec2; b: Vec2 }[] {
  const raw = mergeCollinear(segs.filter((s) => s.source !== 'fill' && !s.dashed && len(s.a, s.b) >= 300 && [0.1, 0.5, 0.9].some((t) => inside({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }))), 30).filter((s) => len(s.a, s.b) >= 600);
  if (raw.length > 400) return [];
  const out: { a: Vec2; b: Vec2 }[] = [];
  raw.forEach((p, i) =>
    raw.slice(i + 1).forEach((q0) => {
      const L = len(p.a, p.b);
      const u = { x: (p.b.x - p.a.x) / L, y: (p.b.y - p.a.y) / L };
      const pos = (r: Vec2) => ({ t: (r.x - p.a.x) * u.x + (r.y - p.a.y) * u.y, o: (r.x - p.a.x) * -u.y + (r.y - p.a.y) * u.x });
      let [s, e] = [pos(q0.a), pos(q0.b)];
      let q = q0;
      if (s.t > e.t) [s, e, q] = [e, s, { a: q0.b, b: q0.a }];
      const d = Math.abs(s.o);
      if (Math.abs(s.o - e.o) > 3 || d < 5 || d > 130 || Math.abs(s.t) > d + 60 || Math.abs(e.t - L) > d + 60) return;
      out.push({ a: { x: (p.a.x + q.a.x) / 2, y: (p.a.y + q.a.y) / 2 }, b: { x: (p.b.x + q.b.x) / 2, y: (p.b.y + q.b.y) / 2 } });
    }),
  );
  return out;
}

const wallFree = (a: Room, b: Room, walls: Wall[], openings: Opening[], tol = 60) => {
  const plain = openings.filter((o) => o.kind === 'open');
  const es = sharedEdges(a.polygon, b.polygon, tol);
  let all = 0;
  let free = 0;
  for (const e of es) {
    const c = connectionAcross(e, walls, plain);
    all += e.len;
    free += c.wall ? Math.min(e.len, c.openingLen) : e.len;
  }
  return { len: all, free };
};

/** 床の高さの数字が違う 2 室の境を、框の線で引き直す。直した組の説明を返す */
export function recutByLevel(rooms: Room[], walls: Wall[], openings: Opening[], segs: Segs, texts: Texts): string[] {
  const said: string[] = [];
  const marks = texts.map((t) => ({ t, v: parseLevelMark(t.str.replace(/\s+/g, '')) })).filter((q) => q.v && q.v.strength === 'fl');
  const levelOf = (poly: Vec2[]) => marks.find((q) => pointInPolygon(q.t, poly));
  for (const e of rooms.filter((r) => r.type === 'entrance')) {
    const me = levelOf(e.polygon);
    if (!me || (me.v!.value ?? 0) > -30) continue;
    for (const o of rooms) {
      if (o === e || o.type === 'stairs' || OUTDOOR_TYPES.includes(o.type)) continue;
      const other = levelOf(o.polygon);
      if (other && other.v!.value === me.v!.value) continue;
      const w = wallFree(e, o, walls, openings);
      if (w.len < 600 || w.free < w.len * 0.7) continue;
      const u = joinPolys(e.polygon, o.polygon, 30);
      trace(`框 ${e.name}×${o.name} 境 ${Math.round(w.len)} つなぐ ${u ? m2(u) : '×'}`);
      if (!u) continue;
      const name = (r: Room) => texts.filter((t) => t.str.replace(/[\s　]/g, '').normalize('NFKC').includes(r.name.normalize('NFKC')) && pointInPolygon(t, r.polygon));
      const mine = [me.t, ...name(e)];
      const theirs = [...(other ? [other.t] : []), ...name(o)];
      if (!theirs.length) continue;
      const lines = frameLines(segs, (p) => pointInPolygon(p, u));
      const paths: Vec2[][] = lines.map((l) => [l.a, l.b]);
      for (const p of lines)
        for (const q of lines) {
          if (p === q) continue;
          for (const [p0, p1] of [[p.a, p.b], [p.b, p.a]])
            for (const [q0, q1] of [[q.a, q.b], [q.b, q.a]]) if (len(p1, q0) < 60) paths.push([p0, { x: (p1.x + q0.x) / 2, y: (p1.y + q0.y) / 2 }, q1]);
        }
      let best: { a: Vec2[]; b: Vec2[]; L: number; n: number } | null = null;
      for (const path of paths) {
        const s = splitPoly(u, path);
        if (!s) continue;
        for (const [a, b] of [s, [s[1], s[0]]]) {
          if (!mine.every((t) => pointInPolygon(t, a)) || !theirs.every((t) => pointInPolygon(t, b)) || m2(a) < 0.8 || m2(b) < 0.8) continue;
          const L = path.slice(1).reduce((x, p, i) => x + len(p, path[i]), 0);
          if (!best || L > best.L) best = { a, b, L, n: path.length };
        }
      }
      trace(`  框の線 ${lines.length} 本 → ${best ? `${m2(best.a)} / ${m2(best.b)}` : '×'}`);
      if (!best) continue;
      if (Math.abs(m2(best.a) - e.area) < 0.15 && Math.abs(m2(best.b) - o.area) < 0.15) continue;
      e.polygon = best.a;
      e.area = m2(best.a);
      o.polygon = best.b;
      o.area = m2(best.b);
      if (!pointInPolygon(o.labelPos, o.polygon)) o.labelPos = interiorPoint(o.polygon);
      if (!pointInPolygon(e.labelPos, e.polygon)) e.labelPos = interiorPoint(e.polygon);
      said.push(`「${e.name}」と「${o.name}」の境を、床の高さの数字と框の線で引きました（要確認）`);
    }
  }
  return said;
}

/** 字を囲む、家具の枠（4 辺とも実線の四角。600〜3,000 × 300〜900mm） */
function inFurniture(t: Vec2, segs: Segs, most: number): boolean {
  const near = segs.filter((s) => !s.dashed && len(s.a, s.b) >= 250 && Math.abs(s.a.x - t.x) < 3200 && Math.abs(s.a.y - t.y) < 3200);
  const side = (k: 'x' | 'y', dir: 1 | -1) => {
    const o = k === 'x' ? 'y' : 'x';
    return near
      .filter((s) => Math.abs(s.a[k] - s.b[k]) < 3 && Math.min(s.a[o], s.b[o]) < t[o] && Math.max(s.a[o], s.b[o]) > t[o] && (s.a[k] - t[k]) * dir > 0)
      .map((s) => Math.abs(s.a[k] - t[k]))
      .sort((p, q) => p - q)[0];
  };
  const [l, r, d, u] = [side('x', -1), side('x', 1), side('y', -1), side('y', 1)];
  if ([l, r, d, u].some((v) => v == null)) return false;
  const [w, h] = [l + r, d + u].sort((p, q) => q - p);
  return w <= 3000 && h <= 900 && h >= 250 && w * h < most;
}

/** 壁も戸も床の手がかりも無い境でつながる区画を、隣の部屋に戻す */
export function joinCueless(rooms: Room[], walls: Wall[], openings: Opening[], segs?: Segs, texts?: Texts): string[] {
  const said: string[] = [];
  for (const r of [...rooms]) {
    if (OUTDOOR_TYPES.includes(r.type) || r.type === 'stairs' || r.labeledTatami) continue;
    const loft = /ロフト$/.test(r.name);
    const label = texts?.filter((t) => t.str.replace(/[\s　]/g, '').normalize('NFKC') === r.name.normalize('NFKC') && pointInPolygon(t, r.polygon)) ?? [];
    const thing = r.type === 'storage' && !/土間|クローク|クロゼ|クローゼ|パントリ|pantry|室$/i.test(r.name) && !!segs && label.length > 0 && label.every((t) => inFurniture(t, segs, r.area * 1e6 * 0.7));
    if (!r.inferred && !loft && !thing) continue;
    let best: { o: Room; len: number; poly: Vec2[] } | null = null;
    for (const o of rooms) {
      if (o === r || OUTDOOR_TYPES.includes(o.type) || (o.inferred && !r.inferred)) continue;
      // 階段の上の吹抜は階段とだけつなぐ
      if ((o.type === 'stairs') !== (r.type === 'void')) continue;
      const w = wallFree(r, o, walls, openings, loft ? 170 : 60);
      if (w.len < 600 || w.free < w.len * 0.85 || (loft && o.type === 'void')) continue;
      const poly = joinPolys(r.polygon, o.polygon, loft ? 170 : 30);
      trace(`手がかり無し ${r.name}(${r.area})→${o.name} 境 ${Math.round(w.len)} ${poly ? '' : `つながらない ${JSON.stringify([r.polygon, o.polygon].map((q) => q.map((p) => [Math.round(p.x), Math.round(p.y)])))}`}`);
      if (poly && (!best || w.len > best.len)) best = { o, len: w.len, poly };
    }
    if (!best) continue;
    best.o.polygon = best.poly;
    best.o.area = m2(best.poly);
    rooms.splice(rooms.indexOf(r), 1);
    said.push(`「${r.name}」（${r.area.toFixed(1)}㎡）は、「${best.o.name}」との間に壁も戸も床の境も無いので、ひと続きの部屋としました（要確認）`);
  }
  return said;
}

/** 設備を読むときの部屋の見方: 名前の無い推定の収納でも、名前のある部屋と壁無しでつながるなら、その部屋の一部として見る */
export function asJoined(rooms: Room[], walls: Wall[], openings: Opening[]): Room[] {
  return rooms.map((r) => {
    if (!r.inferred || (r.type !== 'storage' && r.type !== 'closet')) return r;
    const o = rooms.find((q) => {
      if (q === r || q.inferred || q.type === 'stairs' || OUTDOOR_TYPES.includes(q.type)) return false;
      const w = wallFree(r, q, walls, openings);
      return w.len >= 600 && w.free >= w.len * 0.85;
    });
    return o ? { ...r, type: o.type, name: o.name } : r;
  });
}
