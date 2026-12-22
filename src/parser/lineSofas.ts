/**
 * まっすぐな線だけで描いたソファを読む（平面図）。
 *
 * ARCHITREND の初回プランには、ソファを「L 字の外形の線 ＋ 背もたれの帯の線」で描くものがある
 * （丸いクッションを描かない、線の少ない記号。L 型ソファ＋オットマンも、ひと続きの L 字の外形になる）。
 * 形の読み（symbols.ts）は短い線の多い記号だけ、文脈読み（context.ts）は線 4 本・6 本でちょうど閉じた形だけを見るので、
 *   - 辺が途中で分かれている（座の割りの線が当たる・角が丸い・上に鉢植えが重なって 1 辺が欠ける）L 字のソファ
 *   - 背の帯と両肘のある 1 本のソファ（辺が肘と座で分かれている）
 * が読めず、リビングが「家具の無い部屋」になっていた。
 * ここでは、同じ線上の線分をつないでから（mergeAxisLines）、
 *   L 字: 外側の 2 辺（角を共有する縦・横の線）＋ 内側の 2 辺 ＋ 端の 2 辺が線で覆われ、外側の辺に平行な背の帯の線がある
 *   I 字: 長方形の 4 辺が線で覆われ、長い辺の片側に背の帯、両端に肘の線がある
 * を探す。背の帯の無い L 字（L 型のカウンター・壁の入隅）は読まない。
 * そのほか、読めたソファのまわりの物も読む:
 *   - ソファの前の、何も描いていない小さな四角 → ローテーブル
 *   - ソファのそば・ラグの上の「実線の丸」を鉢植えと読んだもの → 丸いローテーブル
 *   - 45° に振って置いた 1 人掛け（正方形の外形 ＋ 背の帯）→ 椅子
 */
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon, polygonArea } from '../core/geometry';

export interface LineSeg {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
  source?: string;
}

/** 軸に平行な線（横線なら y = c で x が a〜b、縦線なら x = c で y が a〜b） */
export interface AxLine {
  c: number;
  a: number;
  b: number;
}

/** 同じ線上で、隙間 gap 以内に続く線分を 1 本につなぐ（丸い角・座の割りの線で分かれた辺を 1 辺に戻す） */
export function mergeAxisLines(segs: LineSeg[], minLen = 40, gap = 80, tolC = 8): { h: AxLine[]; v: AxLine[] } {
  const hs: AxLine[] = [];
  const vs: AxLine[] = [];
  for (const s of segs) {
    if (s.dashed || s.source === 'fill') continue;
    const dx = Math.abs(s.b.x - s.a.x);
    const dy = Math.abs(s.b.y - s.a.y);
    if (dy < 3 && dx >= minLen) hs.push({ c: (s.a.y + s.b.y) / 2, a: Math.min(s.a.x, s.b.x), b: Math.max(s.a.x, s.b.x) });
    else if (dx < 3 && dy >= minLen) vs.push({ c: (s.a.x + s.b.x) / 2, a: Math.min(s.a.y, s.b.y), b: Math.max(s.a.y, s.b.y) });
  }
  const merge = (ls: AxLine[]) => {
    ls.sort((p, q) => p.c - q.c || p.a - q.a);
    const out: AxLine[] = [];
    const open: AxLine[] = [];
    for (const l of ls) {
      // 同じ線上（c の差 tolC 以内）で、続いている線を探す
      let hit: AxLine | null = null;
      for (let i = open.length - 1; i >= 0; i--) {
        const o = open[i];
        if (l.c - o.c > tolC) {
          open.splice(i, 1);
          continue;
        }
        if (l.a <= o.b + gap && l.b >= o.a - gap) {
          hit = o;
          break;
        }
      }
      if (hit) {
        hit.a = Math.min(hit.a, l.a);
        hit.b = Math.max(hit.b, l.b);
      } else {
        const n = { ...l };
        open.push(n);
        out.push(n);
      }
    }
    return out;
  };
  return { h: merge(hs), v: merge(vs) };
}

/** 線 c 上の区間 a〜b が、線でどれだけ覆われているか（0〜1） */
export function coverage(lines: AxLine[], c: number, a: number, b: number, tolC = 35): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi - lo < 1) return 0;
  const parts: [number, number][] = [];
  for (const l of lines) {
    if (Math.abs(l.c - c) > tolC) continue;
    const p = Math.max(lo, l.a);
    const q = Math.min(hi, l.b);
    if (q > p) parts.push([p, q]);
  }
  parts.sort((p, q) => p[0] - q[0]);
  let sum = 0;
  let end = lo;
  for (const [p, q] of parts) {
    if (q <= end) continue;
    sum += q - Math.max(p, end);
    end = q;
  }
  return sum / (hi - lo);
}

export interface LineSofa {
  /** 外形 */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** 背の中心（家具の基準点） */
  x: number;
  y: number;
  /** 背から部屋側への向き */
  inward: Vec2;
  /** 本体の長さ (mm) */
  w: number;
  /** L 字のとき: 袖（カウチ・オットマン）の、背からの長さ (mm) と、付く端の向き（本体の並びの向きの単位ベクトル） */
  leg?: number;
  legDir?: Vec2;
  /** 座のある範囲（L 字は本体と袖の 2 つ） */
  parts: { minX: number; minY: number; maxX: number; maxY: number }[];
}

const LIVING: RoomType[] = ['ldk', 'living', 'dining'];

/** L 字の外形 ＋ 背の帯 */
export function findLSofas(h: AxLine[], v: AxLine[]): LineSofa[] {
  const out: LineSofa[] = [];
  const len = (l: AxLine) => l.b - l.a;
  const NEAR = 90;
  const Hs = h.filter((l) => len(l) >= 1200 && len(l) <= 3900);
  const Vs = v.filter((l) => len(l) >= 1200 && len(l) <= 3900);
  for (const V of Vs) {
    for (const H of Hs) {
      if (Math.max(len(V), len(H)) < 1500) continue;
      // 角を共有する（V の端と H の端が近い）
      for (const vy of [V.a, V.b]) {
        if (Math.abs(vy - H.c) > NEAR) continue;
        for (const hx of [H.a, H.b]) {
          if (Math.abs(hx - V.c) > NEAR) continue;
          const C = { x: V.c, y: H.c };
          const sx = hx === H.a ? 1 : -1;
          const sy = vy === V.a ? 1 : -1;
          const Lh = len(H);
          const Lv = len(V);
          const farX = sx > 0 ? H.b : H.a;
          const farY = sy > 0 ? V.b : V.a;
          // 内側の辺の候補: 奥行 550〜1,300
          const d2s = v.filter((l) => (l.c - C.x) * sx >= 550 && (l.c - C.x) * sx <= 1300 && (l.c - C.x) * sx <= Lh - 400).map((l) => Math.abs(l.c - C.x));
          const d1s = h.filter((l) => (l.c - C.y) * sy >= 550 && (l.c - C.y) * sy <= 1300 && (l.c - C.y) * sy <= Lv - 400).map((l) => Math.abs(l.c - C.y));
          let best: { d1: number; d2: number; score: number } | null = null;
          for (const d1 of d1s) {
            for (const d2 of d2s) {
              const e3 = coverage(v, farX, C.y, C.y + sy * d1);
              const e4 = coverage(h, C.y + sy * d1, C.x + sx * d2, farX);
              const e5 = coverage(v, C.x + sx * d2, C.y + sy * d1, farY);
              const e6 = coverage(h, farY, C.x, C.x + sx * d2);
              // 内側の 2 辺は線で覆われている。端の 2 辺は、片方が上に重なった物（鉢植え）で欠けていてもよい
              if (e4 < 0.7 || e5 < 0.7) continue;
              if (!((e3 >= 0.7 && e6 >= 0.2) || (e6 >= 0.7 && e3 >= 0.2))) continue;
              const score = e3 + e4 + e5 + e6;
              if (!best || score > best.score) best = { d1, d2, score };
            }
          }
          if (!best) continue;
          // 背の帯: 外側の辺に平行な線が、辺から 180〜360 の所に、辺の 4 割以上
          const stripV = v.some((l) => (l.c - C.x) * sx >= 180 && (l.c - C.x) * sx <= 360 && Math.min(l.b, Math.max(V.a, V.b)) - Math.max(l.a, Math.min(V.a, V.b)) >= Lv * 0.4);
          const stripH = h.some((l) => (l.c - C.y) * sy >= 180 && (l.c - C.y) * sy <= 360 && Math.min(l.b, H.b) - Math.max(l.a, H.a) >= Lh * 0.4);
          if (!stripV && !stripH) continue;
          const minX = Math.min(C.x, farX);
          const maxX = Math.max(C.x, farX);
          const minY = Math.min(C.y, farY);
          const maxY = Math.max(C.y, farY);
          if (out.some((o) => Math.abs(o.minX - minX) < 100 && Math.abs(o.maxX - maxX) < 100 && Math.abs(o.minY - minY) < 100 && Math.abs(o.maxY - maxY) < 100)) continue;
          // 本体 = 長い方の辺（同じなら背の帯のある方）
          const mainV = Lv > Lh + 50 ? true : Lh > Lv + 50 ? false : stripV;
          const armV = { minX: Math.min(C.x, C.x + sx * best.d2), maxX: Math.max(C.x, C.x + sx * best.d2), minY, maxY };
          const armH = { minX, maxX, minY: Math.min(C.y, C.y + sy * best.d1), maxY: Math.max(C.y, C.y + sy * best.d1) };
          const parts = [armV, armH];
          if (mainV) out.push({ minX, minY, maxX, maxY, x: C.x, y: (C.y + farY) / 2, inward: { x: sx, y: 0 }, w: Lv, leg: Lh, legDir: { x: 0, y: -sy }, parts });
          else out.push({ minX, minY, maxX, maxY, x: (C.x + farX) / 2, y: C.y, inward: { x: 0, y: sy }, w: Lh, leg: Lv, legDir: { x: -sx, y: 0 }, parts });
        }
      }
    }
  }
  return out;
}

/** 長方形の外形 ＋ 背の帯 ＋ 両肘 */
export function findArmSofas(h: AxLine[], v: AxLine[]): LineSofa[] {
  const out: LineSofa[] = [];
  const len = (l: AxLine) => l.b - l.a;
  const scan = (long: AxLine[], cross: AxLine[], vertical: boolean) => {
    for (const B of long) {
      const L = len(B);
      if (L < 1500 || L > 3200) continue;
      for (const s of [1, -1]) {
        // 向かいの長い辺（奥行 750〜1,150）
        const fronts = [...new Set(long.filter((l) => (l.c - B.c) * s >= 750 && (l.c - B.c) * s <= 1150).map((l) => Math.round(l.c)))];
        for (const fc of fronts) {
          const D = Math.abs(fc - B.c);
          if (coverage(long, fc, B.a, B.b, 40) < 0.85) continue;
          if (coverage(cross, B.a, B.c, fc, 40) < 0.85 || coverage(cross, B.b, B.c, fc, 40) < 0.85) continue;
          // 背の帯: 背の辺から 180〜360 に、長さの 6 割以上の平行な線
          const strip = long.find((l) => (l.c - B.c) * s >= 180 && (l.c - B.c) * s <= 360 && Math.min(l.b, B.b) - Math.max(l.a, B.a) >= L * 0.6);
          if (!strip) continue;
          const sd = Math.abs(strip.c - B.c);
          // 向かいの辺の側には帯が無い（両側に帯のある形 = 枠・棚は違う）
          if (long.some((l) => (fc - l.c) * s >= 120 && (fc - l.c) * s <= 360 && Math.min(l.b, B.b) - Math.max(l.a, B.a) >= L * 0.6)) continue;
          // 両肘: 両端から 150〜360 の所に、背の帯から前の辺までの線
          const arm = (end: number, dir: 1 | -1) => cross.some((l) => (l.c - end) * dir >= 150 && (l.c - end) * dir <= 360 && Math.min(l.b, Math.max(B.c + s * sd, fc)) - Math.max(l.a, Math.min(B.c + s * sd, fc)) >= (D - sd) * 0.6);
          if (!arm(B.a, 1) || !arm(B.b, -1)) continue;
          const lo = Math.min(B.c, fc);
          const hi = Math.max(B.c, fc);
          const r = vertical ? { minX: lo, maxX: hi, minY: B.a, maxY: B.b } : { minX: B.a, maxX: B.b, minY: lo, maxY: hi };
          if (out.some((o) => Math.abs(o.minX - r.minX) < 100 && Math.abs(o.maxX - r.maxX) < 100 && Math.abs(o.minY - r.minY) < 100 && Math.abs(o.maxY - r.maxY) < 100)) continue;
          out.push({ ...r, x: vertical ? B.c : (B.a + B.b) / 2, y: vertical ? (B.a + B.b) / 2 : B.c, inward: vertical ? { x: s, y: 0 } : { x: 0, y: s }, w: L, parts: [r] });
        }
      }
    }
  };
  scan(v, h, true);
  scan(h, v, false);
  return out;
}

/** 45° に振って置いた 1 人掛け: 斜めの正方形（1 辺 600〜950）の 4 辺 ＋ 1 辺に平行な背の帯。中心・背から座への向き・幅 */
export function findTiltedChairs(segs: LineSeg[]): { x: number; y: number; inward: Vec2; w: number }[] {
  const diag: { a: Vec2; b: Vec2; u: Vec2; L: number }[] = [];
  for (const s of segs) {
    if (s.dashed || s.source === 'fill') continue;
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const L = Math.hypot(dx, dy);
    if (L < 450 || L > 1000) continue;
    const ang = Math.abs(Math.atan2(dy, dx) * 180) / Math.PI;
    const off = Math.min(Math.abs(ang - 45), Math.abs(ang - 135));
    if (off > 20) continue;
    diag.push({ a: s.a, b: s.b, u: { x: dx / L, y: dy / L }, L });
  }
  const out: { x: number; y: number; inward: Vec2; w: number }[] = [];
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) <= 45;
  for (let i = 0; i < diag.length; i++) {
    const A = diag[i];
    if (A.L < 600 || A.L > 950) continue;
    // A の両端から、直角に出る同じ長さの辺 2 本と、向かいの辺
    const sides = diag.filter((o) => o !== A && Math.abs(o.u.x * A.u.x + o.u.y * A.u.y) < 0.05 && Math.abs(o.L - A.L) <= 60);
    const sa = sides.find((o) => near(o.a, A.a) || near(o.b, A.a));
    const sb = sides.find((o) => near(o.a, A.b) || near(o.b, A.b));
    if (!sa || !sb) continue;
    const farA = near(sa.a, A.a) ? sa.b : sa.a;
    const farB = near(sb.a, A.b) ? sb.b : sb.a;
    const opp = diag.find((o) => o !== A && Math.abs(o.u.x * A.u.y - o.u.y * A.u.x) < 0.05 && ((near(o.a, farA) && near(o.b, farB)) || (near(o.b, farA) && near(o.a, farB))));
    if (!opp) continue;
    const c = { x: (A.a.x + A.b.x + farA.x + farB.x) / 4, y: (A.a.y + A.b.y + farA.y + farB.y) / 4 };
    if (out.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < 300)) continue;
    // 背の帯: どれかの辺に平行で、辺から 60〜260 内側にある線（辺の 6 割以上の長さ）
    const edges = [
      { p: A.a, q: A.b },
      { p: farA, q: farB },
      { p: A.a, q: farA },
      { p: A.b, q: farB },
    ];
    let back: Vec2 | null = null;
    for (const e of edges) {
      const L = Math.hypot(e.q.x - e.p.x, e.q.y - e.p.y);
      const u = { x: (e.q.x - e.p.x) / L, y: (e.q.y - e.p.y) / L };
      const m = { x: (e.p.x + e.q.x) / 2, y: (e.p.y + e.q.y) / 2 };
      const n0 = { x: c.x - m.x, y: c.y - m.y };
      const nl = Math.hypot(n0.x, n0.y) || 1;
      const n = { x: n0.x / nl, y: n0.y / nl };
      const has = diag.some((o) => {
        if (Math.abs(o.u.x * u.y - o.u.y * u.x) > 0.05 || o.L < L * 0.6) return false;
        const om = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
        const dn = (om.x - m.x) * n.x + (om.y - m.y) * n.y;
        const du = Math.abs((om.x - m.x) * u.x + (om.y - m.y) * u.y);
        return dn >= 60 && dn <= 260 && du <= 120;
      });
      if (has) {
        if (back) {
          // 2 辺以上に帯がある = 椅子ではない（枠・二重線の箱）
          back = null;
          break;
        }
        back = n;
      }
    }
    if (!back) continue;
    out.push({ x: c.x, y: c.y, inward: back, w: A.L });
  }
  return out;
}

/**
 * ソファの正面の壁際の、ソファの背に平行な薄い板（厚み 60〜160・長さ 1.0〜2.4m。4 辺が線で覆われている）= 壁掛けのテレビ。
 * その後ろに奥行 200〜560 の台（テレビボード）が続いていれば、台の長さと奥の面も返す
 */
export function findFacingTv(h: AxLine[], v: AxLine[], sofa: { x: number; y: number; inward: Vec2; w: number }): { c: Vec2; L: number; back: number; board?: number } | null {
  const vertical = Math.abs(sofa.inward.x) > 0.5; // テレビの長手が縦
  const long = vertical ? v : h;
  const cross = vertical ? h : v;
  const s = vertical ? sofa.inward.x : sofa.inward.y;
  const pos = vertical ? sofa.x : sofa.y; // 背の位置
  const mid = vertical ? sofa.y : sofa.x;
  let best: { c: Vec2; L: number; back: number; board?: number; f: number } | null = null;
  for (const A of long) {
    const L = A.b - A.a;
    if (L < 1000 || L > 2400) continue;
    const f = (A.c - pos) * s;
    if (f < 1800 || f > 6000) continue;
    // ソファの幅と重なる
    if (Math.min(A.b, mid + sofa.w / 2 + 600) - Math.max(A.a, mid - sofa.w / 2 - 600) < L * 0.5) continue;
    // 奥の面: 60〜160 奥に、同じ範囲を覆う線（後ろの壁の板の線と重なって 1 本につながっていることがある）
    const B = long.find((l) => (l.c - A.c) * s >= 60 && (l.c - A.c) * s <= 160 && l.a <= A.a + 60 && l.b >= A.b - 60);
    if (!B) continue;
    if (coverage(cross, A.a, A.c, B.c, 40) < 0.7 || coverage(cross, A.b, A.c, B.c, 40) < 0.7) continue;
    // 後ろの台・板壁: テレビの奥の面から 150〜620 奥に、テレビの幅を覆う線（部屋の壁の面・台の奥の面）があれば、
    // そこを背にしたテレビボード。長さは、テレビのすぐ後ろの板（テレビより長い線）があればその長さ
    let board: number | undefined;
    let back = B.c;
    const K = long.filter((l) => (l.c - B.c) * s >= 150 && (l.c - B.c) * s <= 620 && l.a <= A.a + 60 && l.b >= A.b - 60).sort((p, q) => (p.c - q.c) * s)[0];
    if (K) {
      const fronts = long.filter((l) => (l.c - B.c) * s >= 0 && (l.c - K.c) * s < 0 && l.a <= A.a + 60 && l.b >= A.b - 60 && l.b - l.a >= L + 200);
      board = fronts.length ? Math.max(...fronts.map((l) => l.b - l.a)) : L + 600;
      back = K.c;
    }
    if (!best || f < best.f) best = { c: vertical ? { x: (A.c + B.c) / 2, y: (A.a + A.b) / 2 } : { x: (A.a + A.b) / 2, y: (A.c + B.c) / 2 }, L, back, board, f };
  }
  return best;
}

export interface LineSofaResult {
  items: FurnitureItem[];
  /** 外す家具（丸いテーブルを鉢植えと読んだもの）の id */
  drop: string[];
  trace: string[];
}

/**
 * @param cands 文脈読みの長方形の候補（種類の付いていないもの = ローテーブルの候補）
 * @param existing 読めている家具（ソファのある所は読まない。そばの丸い鉢植えは丸いローテーブルに）
 * @param rounds 実線でひと続きに描いた丸（中心と直径）。点線の丸（植栽）は入れない
 */
export function readLineSofas(
  segs: LineSeg[],
  rooms: Room[],
  cands: { cx: number; cy: number; w: number; h: number; inner: number; kind?: string }[],
  existing: FurnitureItem[],
  rounds: { x: number; y: number; d: number }[],
  level: number,
): LineSofaResult {
  const res: LineSofaResult = { items: [], drop: [], trace: [] };
  const g = globalThis as { __NO_LINE_SOFAS?: boolean; __NO_ROUND_TABLE?: boolean; __NO_TILT_CHAIR?: boolean; __NO_FACING_TV?: boolean };
  let seq = 0;
  const id = () => `pl${level}_${++seq}`;
  const rotOf = (inward: Vec2) => {
    const along = { x: inward.y, y: -inward.x };
    return Math.round((((Math.atan2(along.y, along.x) * 180) / Math.PI) % 360 + 360) % 360);
  };
  const sofaRects: { minX: number; minY: number; maxX: number; maxY: number; roomId: string; inward: Vec2; x: number; y: number; parts: LineSofa['parts']; room: Room }[] = [];
  const livingRooms = rooms.filter((r) => LIVING.includes(r.type) || (r.type === 'other' && Math.abs(polygonArea(r.polygon)) >= 12e6));
  if (!g.__NO_LINE_SOFAS && livingRooms.length) {
    for (const room of livingRooms) {
      const xs = room.polygon.map((p) => p.x);
      const ys = room.polygon.map((p) => p.y);
      const bb = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
      const inBB = (p: Vec2) => p.x >= bb.minX - 50 && p.x <= bb.maxX + 50 && p.y >= bb.minY - 50 && p.y <= bb.maxY + 50;
      const { h, v } = mergeAxisLines(segs.filter((s) => inBB(s.a) && inBB(s.b)));
      const roomArea = Math.abs(polygonArea(room.polygon));
      const found = [...findLSofas(h, v), ...findArmSofas(h, v)];
      for (const sf of found) {
        const corners = [
          { x: sf.minX + 60, y: sf.minY + 60 },
          { x: sf.maxX - 60, y: sf.minY + 60 },
          { x: sf.minX + 60, y: sf.maxY - 60 },
          { x: sf.maxX - 60, y: sf.maxY - 60 },
        ];
        if (!corners.every((c) => pointInPolygon(c, room.polygon))) continue;
        // 部屋の形そのもの（L 字の小部屋の壁の線）は読まない
        if ((sf.maxX - sf.minX) * (sf.maxY - sf.minY) > roomArea * 0.4) continue;
        const hitsItem = (it: FurnitureItem) => it.x > sf.minX - 150 && it.x < sf.maxX + 150 && it.y > sf.minY - 150 && it.y < sf.maxY + 150;
        // すでに家具（ソファ・キッチン・ベッド・食卓・造作）が読めている所は読まない
        if (existing.some((it) => it.roomId === room.id && ['sofa', 'kitchen', 'bed', 'dining', 'builtin', 'washstand', 'desk'].includes(it.kind) && hitsItem(it))) continue;
        if (sofaRects.some((o) => o.minX < sf.maxX && o.maxX > sf.minX && o.minY < sf.maxY && o.maxY > sf.minY)) continue;
        const along = { x: sf.inward.y, y: -sf.inward.x };
        const it: FurnitureItem = { id: id(), kind: 'sofa', x: Math.round(sf.x), y: Math.round(sf.y), rot: rotOf(sf.inward), roomId: room.id, w: +Math.min(3.6, Math.max(1.5, sf.w / 1000)).toFixed(2) };
        if (sf.leg && sf.legDir) {
          it.shape = 'l';
          it.legSide = sf.legDir.x * along.x + sf.legDir.y * along.y > 0 ? 'right' : 'left';
          it.leg = +Math.min(2.4, Math.max(1.2, sf.leg / 1000)).toFixed(2);
        }
        res.items.push(it);
        // 正面の壁際の薄い板 = 壁掛けのテレビ（後ろに台があればテレビボード）
        if (!g.__NO_FACING_TV && !existing.some((o) => o.kind === 'tv' && o.roomId === room.id) && !res.items.some((o) => o.kind === 'tv' && o.roomId === room.id)) {
          const tv = findFacingTv(h, v, sf);
          if (tv) {
            const tin = { x: -sf.inward.x, y: -sf.inward.y };
            const vert = Math.abs(sf.inward.x) > 0.5;
            const origin = vert ? { x: tv.back, y: tv.c.y } : { x: tv.c.x, y: tv.back };
            if (tv.board) res.items.push({ id: id(), kind: 'tv', x: Math.round(origin.x), y: Math.round(origin.y), rot: rotOf(tin), roomId: room.id, w: +Math.min(3.6, Math.max(1.6, tv.board / 1000)).toFixed(2) });
            else res.items.push({ id: id(), kind: 'tv', mount: 'wall', x: Math.round(origin.x), y: Math.round(origin.y), rot: rotOf(tin), roomId: room.id, w: +(tv.L / 1000).toFixed(2) });
            res.trace.push(`${level}F ${room.name}: ソファの正面の薄い板 ${Math.round(tv.L)}${tv.board ? `（後ろに台 ${Math.round(tv.board)}）→ テレビボード` : ' → 壁掛けテレビ'}`);
          }
        }
        sofaRects.push({ minX: sf.minX, minY: sf.minY, maxX: sf.maxX, maxY: sf.maxY, roomId: room.id, inward: sf.inward, x: sf.x, y: sf.y, parts: sf.parts, room });
        res.trace.push(`${level}F ${room.name}: ${sf.leg ? `L 字の外形 ${Math.round(sf.w)}×${Math.round(sf.leg)}` : `背と両肘のある長方形 ${Math.round(sf.w)}`}（背の帯あり）→ ${sf.leg ? 'L 型ソファ' : 'ソファ'}`);
      }
    }
  }
  // 読めているソファ（ここで読んだもの＋形の読み・文脈読みのもの）
  const allSofas: { x: number; y: number; roomId?: string; cx: number; cy: number }[] = [
    ...sofaRects.map((s) => ({ x: s.x, y: s.y, roomId: s.roomId, cx: (s.minX + s.maxX) / 2, cy: (s.minY + s.maxY) / 2 })),
    ...existing.filter((it) => it.kind === 'sofa').map((it) => ({ x: it.x, y: it.y, roomId: it.roomId, cx: it.x, cy: it.y })),
  ];
  const roomAt = (p: Vec2) => rooms.find((r) => pointInPolygon(p, r.polygon));
  /** 四角の外形から部屋の輪郭（壁芯）までの距離 */
  const edgeDist = (room: Room, cd: { cx: number; cy: number; w: number; h: number }) => {
    let d = Infinity;
    const pts = [
      { x: cd.cx - cd.w / 2, y: cd.cy },
      { x: cd.cx + cd.w / 2, y: cd.cy },
      { x: cd.cx, y: cd.cy - cd.h / 2 },
      { x: cd.cx, y: cd.cy + cd.h / 2 },
    ];
    for (const p of pts) for (let i = 0; i < room.polygon.length; i++) d = Math.min(d, distPointSegment(p, room.polygon[i], room.polygon[(i + 1) % room.polygon.length]));
    return d;
  };
  // --- ここで読んだソファの前の小さな四角 → ローテーブル（context.ts はソファを知らなかったので読めていない）---
  for (const s of sofaRects) {
    if (existing.some((it) => it.kind === 'coffeeTable' && it.roomId === s.roomId) || res.items.some((it) => it.kind === 'coffeeTable' && it.roomId === s.roomId)) continue;
    const c = cands
      .filter((cd) => !cd.kind && cd.inner <= 2)
      .filter((cd) => {
        const L = Math.max(cd.w, cd.h);
        const S = Math.min(cd.w, cd.h);
        if (!(S >= 380 && S <= 1100 && L >= 700 && L <= 1400)) return false;
        if (s.parts.some((p) => cd.cx > p.minX && cd.cx < p.maxX && cd.cy > p.minY && cd.cy < p.maxY)) return false;
        // 壁に付いた四角（戸の開く範囲・壁沿いの台）はローテーブルではない
        if (edgeDist(s.room, cd) < 250) return false;
        const f = (cd.cx - s.x) * s.inward.x + (cd.cy - s.y) * s.inward.y;
        return f >= 600 && f <= 2600 && Math.hypot(cd.cx - (s.minX + s.maxX) / 2, cd.cy - (s.minY + s.maxY) / 2) <= 2600 && roomAt({ x: cd.cx, y: cd.cy })?.id === s.roomId;
      })
      .sort((p, q) => Math.hypot(p.cx - s.x, p.cy - s.y) - Math.hypot(q.cx - s.x, q.cy - s.y))[0];
    if (!c) continue;
    const longX = c.w >= c.h;
    // 長手がソファの背に平行なら背と同じ向き、直角なら 90° 回す
    const inward = (longX ? Math.abs(s.inward.y) > 0.5 : Math.abs(s.inward.x) > 0.5) ? s.inward : { x: -s.inward.y, y: s.inward.x };
    // 3D のローテーブルは、基準点から部屋側へ 0.3m の所が中心
    res.items.push({ id: id(), kind: 'coffeeTable', x: Math.round(c.cx - inward.x * 300), y: Math.round(c.cy - inward.y * 300), rot: rotOf(inward), roomId: s.roomId, w: +(Math.max(c.w, c.h) / 1000).toFixed(2), d: +(Math.min(c.w, c.h) / 1000).toFixed(2) });
    res.trace.push(`${level}F ソファの前の四角 ${Math.round(c.w)}×${Math.round(c.h)} → ローテーブル`);
  }
  // --- 実線の丸を鉢植えと読んだもの: ソファのそば（2.6m 以内）なら丸いローテーブル ---
  if (!g.__NO_ROUND_TABLE) {
    for (const it of existing) {
      if (it.kind !== 'plant') continue;
      const rd = rounds.find((r) => Math.hypot(r.x - it.x, r.y - it.y) <= Math.max(150, r.d * 0.2) && r.d >= 550 && r.d <= 1300);
      if (!rd) continue;
      const room = roomAt({ x: rd.x, y: rd.y });
      if (!room || !(LIVING.includes(room.type) || room.type === 'other' || room.type === 'japanese')) continue;
      const sofa = allSofas.find((s) => s.roomId === room.id && Math.hypot(s.cx - rd.x, s.cy - rd.y) <= 2600);
      // ソファのそばでない実線の丸は、鉢かテーブルか決め手が無いのでそのまま
      // （階段わきの丸に「ツリー」と引き出し線で書いた図面がある。居間の中というだけでは決めない）
      if (!sofa) continue;
      res.drop.push(it.id);
      if (existing.some((o) => o.kind === 'coffeeTable' && o.roomId === room.id && Math.hypot(o.x - rd.x, o.y - rd.y) < 700) || res.items.some((o) => o.kind === 'coffeeTable' && o.roomId === room.id)) continue;
      res.items.push({ id: id(), kind: 'coffeeTable', x: Math.round(rd.x), y: Math.round(rd.y - 300), rot: 0, roomId: room.id, w: +(rd.d / 1000).toFixed(2) });
      res.trace.push(`${level}F ${room.name}: ソファのそばの実線の丸（直径 ${Math.round(rd.d)}）→ 丸いテーブル（鉢植えにしない）`);
    }
  }
  // --- 45° に振った 1 人掛け（ソファのある部屋だけ）---
  if (!g.__NO_TILT_CHAIR && allSofas.length) {
    for (const ch of findTiltedChairs(segs)) {
      const room = roomAt({ x: ch.x, y: ch.y });
      if (!room || !allSofas.some((s) => s.roomId === room.id && Math.hypot(s.cx - ch.x, s.cy - ch.y) <= 4500)) continue;
      const along = { x: ch.inward.y, y: -ch.inward.x };
      const rot = Math.round((((Math.atan2(along.y, along.x) * 180) / Math.PI) % 360 + 360) % 360);
      // 3D の 1 人掛けは中心が基準点（findTiltedChairs も中心を返す）
      res.items.push({ id: id(), kind: 'chair', x: Math.round(ch.x), y: Math.round(ch.y), rot, roomId: room.id, w: +(ch.w / 1000).toFixed(2) });
      res.trace.push(`${level}F ${room.name}: 斜めに置いた正方形 ${Math.round(ch.w)}（背の帯あり）→ 1 人掛け`);
    }
  }
  return res;
}
