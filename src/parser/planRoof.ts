/**
 * 上の階の平面図に描かれた、下の階の屋根の線を読む。
 *
 * 提案図の 2 階平面図には、1 階の屋根（下屋）が「軒先の外形＋はぜの線」で描かれていることがある:
 * 立平葺き・瓦棒葺きのはぜ（継ぎ目）を、等間隔（333・455 など）の細い平行線で、屋根の端から端まで引く。
 * はぜは水の流れる向きに通るので、線の向き = 流れの向き、線の端 = 軒先・壁ぎわ、線の並ぶ範囲 = 屋根の範囲が分かる
 * （玄関ポーチの上まで伸びる屋根・軒を出さない側・深く出す側）。
 * これまでは平面図に屋根の形が無い前提で、下屋は「外形どおり・軒 100・上の階に接する側が高い」の推定だった。
 *
 * 読めるのは範囲と流れの軸まで。勾配は平面図に無いので推定のまま（立面図があればそちら）。
 * 高い側は「はぜの向きで、上の階のある側」。上の階がはぜの向きの両側に同じだけあるときは決めない。
 * 等間隔の線は屋根のほかにもある（デッキ・タイル・階段）ので、間隔・本数・下の階の上に載っている割合で確かめ、
 * 縦横どちらにも同じ並びがあるとき（タイルの目地）は屋根にしない。
 */
import type { Floor, RoofHigh, RoofPatch, Vec2 } from '../core/types';
import { insideLoops, polygonArea } from '../core/geometry';
import { polygonToRects, rectsOutline, type Rect } from '../core/rects';
import { roofLoops } from '../core/roofGrid';
import { groupLoops, unionRects } from '../core/roofFootprint';
import type { Seg } from './walls';

export interface PlanRoof {
  /** 屋根の掛かる階（線が描かれていた図の 1 つ下の階） */
  level: number;
  /** 線が描かれていた図の階 */
  fromLevel: number;
  /** 軒先の外形（モデル座標 mm。読んだときの上の階の位置。上の階の載る所も含む） */
  loop: Vec2[];
  /** はぜの線の向き（x = 図面の横、y = 縦）。水はこの向きに流れる */
  seam: 'x' | 'y';
  /** はぜの間隔（mm）と本数 */
  pitch: number;
  lines: number;
  /** 読んだときの上の階の外形の左上（あとで上の階を動かしたら、屋根の線も同じだけ動かす） */
  anchor: Vec2;
}

interface Line {
  /** 線の位置（線に直交する向きの座標） */
  c: number;
  /** 線に沿う向きの範囲 */
  lo: number;
  hi: number;
}

/** 重なる・つながる区間をまとめる */
const mergeSpans = (spans: [number, number][], gap: number): [number, number][] => {
  const s = spans.slice().sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [lo, hi] of s) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + gap) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
};
const overlap = (a: [number, number], b: [number, number]): number => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
/** a から b の区間を引いた残り */
const minus = (a: [number, number], bs: [number, number][]): [number, number][] => {
  let rest: [number, number][] = [a];
  for (const b of bs) rest = rest.flatMap(([lo, hi]): [number, number][] => (b[1] <= lo || b[0] >= hi ? [[lo, hi]] : [[lo, Math.min(hi, b[0])], [Math.max(lo, b[1]), hi]])).filter(([lo, hi]) => hi - lo > 1);
  return rest;
};

const bboxOfLoops = (loops: Vec2[][]) => {
  const pts = loops.flat();
  return { minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)) };
};

/** はぜの間隔として読む範囲（mm）: 立平 333 前後〜瓦棒 455 前後。デッキの板（〜150）・階段の段（〜260）・タイル 600 角は入らない */
const PITCH_MIN = 280;
const PITCH_MAX = 520;
/** はぜの線と読む最小の本数 */
const MIN_LINES = 6;

/**
 * 細い平行線の集まりから、等間隔の並び（はぜ）を探す。lines は同じ向きの線（位置 c・範囲 lo〜hi）。
 * 2 本ひと組で描くはぜ（10mm ほど離れた 2 本線）は 1 本にまとめる。返り値: 位置ごとの区間（位置の順）と間隔
 */
export function findSeams(lines: Line[]): { seams: { c: number; spans: [number, number][] }[]; pitch: number; rest: Line[] } | null {
  // 位置が近く（30mm 以内）、範囲も重なる線を 1 本に（2 本線のはぜ・重ね描き）。位置が近くても離れた所の線は別の線
  const sorted = lines.slice().sort((a, b) => a.c - b.c);
  const groups: { c: number; n: number; lo: number; hi: number }[] = [];
  for (const l of sorted) {
    const g = groups.find((q) => l.c - q.c / q.n <= 30 && overlap([q.lo, q.hi], [l.lo, l.hi]) >= Math.min(q.hi - q.lo, l.hi - l.lo) * 0.5);
    if (g) {
      g.c += l.c;
      g.n++;
      g.lo = Math.min(g.lo, l.lo);
      g.hi = Math.max(g.hi, l.hi);
    } else groups.push({ c: l.c, n: 1, lo: l.lo, hi: l.hi });
  }
  const gs = groups.map((g) => ({ c: g.c / g.n, lo: g.lo, hi: g.hi })).sort((a, b) => a.c - b.c);
  if (gs.length < MIN_LINES) return null;
  // いちばん多い間隔（すぐ隣でなくても、範囲の重なる線どうしの間隔）
  const gaps: number[] = [];
  for (let i = 0; i < gs.length; i++)
    for (let j = i + 1; j < gs.length && gs[j].c - gs[i].c <= PITCH_MAX; j++) {
      const d = gs[j].c - gs[i].c;
      if (d >= PITCH_MIN && overlap([gs[i].lo, gs[i].hi], [gs[j].lo, gs[j].hi]) > 300) gaps.push(d);
    }
  if (gaps.length < MIN_LINES - 1) return null;
  let pitch = 0;
  let votes = 0;
  for (const d of gaps) {
    const v = gaps.filter((q) => Math.abs(q - d) <= Math.max(6, d * 0.02)).length;
    if (v > votes) {
      votes = v;
      pitch = d;
    }
  }
  if (votes < MIN_LINES - 1) return null;
  const same = gaps.filter((q) => Math.abs(q - pitch) <= Math.max(6, pitch * 0.02));
  pitch = same.reduce((s, q) => s + q, 0) / same.length;
  // その間隔でつながる線の列（1 本抜けていてもつなぐ）。いちばん長い列を採る
  const tol = Math.max(8, pitch * 0.025);
  const len = gs.map(() => 1);
  const prev = gs.map(() => -1);
  for (let i = 0; i < gs.length; i++)
    for (let j = 0; j < i; j++) {
      const d = gs[i].c - gs[j].c;
      if ((Math.abs(d - pitch) <= tol || Math.abs(d - 2 * pitch) <= tol * 2) && len[j] + 1 > len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
    }
  let end = 0;
  for (let i = 1; i < gs.length; i++) if (len[i] > len[end]) end = i;
  if (len[end] < MIN_LINES) return null;
  const chain: number[] = [];
  for (let i = end; i >= 0; i = prev[i]) chain.unshift(i);
  // はぜは隣どうしが続く。列の線の間に、どちらとも重なる別の線が何本もあるのは、もっと細かい並び（板の目地など）の飛び飛びを拾っただけ
  let between = 0;
  for (let k = 0; k + 1 < chain.length; k++) {
    const a = gs[chain[k]];
    const b = gs[chain[k + 1]];
    if (gs.some((g) => g.c > a.c + 30 && g.c < b.c - 30 && overlap([g.lo, g.hi], [a.lo, a.hi]) > 300 && overlap([g.lo, g.hi], [b.lo, b.hi]) > 300)) between++;
  }
  if (between > (chain.length - 1) * 0.2) return null;
  // 列の線と同じ位置にある別の線（途中で切れて描かれたはぜ）も、そのはぜの区間に入れる
  const used = new Set(chain);
  const seams = chain.map((i) => {
    const spans: [number, number][] = [[gs[i].lo, gs[i].hi]];
    gs.forEach((g, k) => {
      if (!used.has(k) && Math.abs(g.c - gs[i].c) <= 4 && g.hi - g.lo >= 600) {
        used.add(k);
        spans.push([g.lo, g.hi]);
      }
    });
    return { c: gs[i].c, spans: mergeSpans(spans, 60) };
  });
  const rest = gs.filter((_, k) => !used.has(k)).map((g) => ({ c: g.c, lo: g.lo, hi: g.hi }));
  return { seams, pitch, rest };
}

/**
 * はぜの列から屋根の範囲（四角形の集まり。向きは「はぜに直交する向き = c、沿う向き = s」）。
 * 隣り合うはぜの両方がある区間は屋根。片方だけの区間は、間に屋根の端の線があればそこまで、上の階の中なら隣のはぜまで。
 * いちばん外のはぜの外は、1 間隔以内に屋根の端の線があればそこまで
 */
export function seamRegion(seams: { c: number; spans: [number, number][] }[], pitch: number, edges: Line[], inUpper: (c: number, s: number) => boolean): { c0: number; c1: number; s0: number; s1: number }[] {
  const out: { c0: number; c1: number; s0: number; s1: number }[] = [];
  const edgeBetween = (cLo: number, cHi: number, span: [number, number]) => edges.find((e) => e.c > cLo + 5 && e.c < cHi - 5 && overlap([e.lo, e.hi], span) >= (span[1] - span[0]) * 0.7);
  for (let i = 0; i + 1 < seams.length; i++) {
    const a = seams[i];
    const b = seams[i + 1];
    const both: [number, number][] = [];
    for (const p of a.spans) for (const q of b.spans) if (overlap(p, q) > 1) both.push([Math.max(p[0], q[0]), Math.min(p[1], q[1])]);
    for (const [s0, s1] of both) out.push({ c0: a.c, c1: b.c, s0, s1 });
    // 片方だけの区間
    for (const [me, other, fromA] of [
      [a, b, true],
      [b, a, false],
    ] as const)
      for (const sp of me.spans)
        for (const part of minus(sp, other.spans)) {
          if (part[1] - part[0] < 100) continue;
          const e = edgeBetween(a.c, b.c, part);
          if (e) out.push(fromA ? { c0: a.c, c1: e.c, s0: part[0], s1: part[1] } : { c0: e.c, c1: b.c, s0: part[0], s1: part[1] });
          else if (inUpper((a.c + b.c) / 2, (part[0] + part[1]) / 2)) out.push({ c0: a.c, c1: b.c, s0: part[0], s1: part[1] });
        }
  }
  // いちばん外のはぜの外
  const first = seams[0];
  const last = seams[seams.length - 1];
  for (const sp of first.spans) {
    const e = edges.filter((q) => q.c < first.c - 5 && q.c >= first.c - pitch - 8 && overlap([q.lo, q.hi], sp) >= (sp[1] - sp[0]) * 0.7).sort((p, q) => p.c - q.c)[0];
    if (e) out.push({ c0: e.c, c1: first.c, s0: sp[0], s1: sp[1] });
  }
  for (const sp of last.spans) {
    const e = edges.filter((q) => q.c > last.c + 5 && q.c <= last.c + pitch + 8 && overlap([q.lo, q.hi], sp) >= (sp[1] - sp[0]) * 0.7).sort((p, q) => q.c - p.c)[0];
    if (e) out.push({ c0: last.c, c1: e.c, s0: sp[0], s1: sp[1] });
  }
  return out;
}

/**
 * 各階の平面図（モデル座標に直した線）から、1 つ下の階の屋根の線を読む。
 * segsOf(f) = 階 f の図の線（図の座標）、shift = 図の座標 → モデル座標のずらし量
 */
export function readPlanRoofs(floors: Floor[], segsOf: (f: Floor) => Seg[] | undefined, shift: Vec2 = { x: 0, y: 0 }): PlanRoof[] {
  if ((globalThis as { __NO_PLAN_ROOF?: boolean }).__NO_PLAN_ROOF) return [];
  const out: PlanRoof[] = [];
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  for (let k = 1; k < sorted.length; k++) {
    const up = sorted[k];
    const low = sorted[k - 1];
    const segs = segsOf(up);
    const U = roofLoops(up);
    const Lw = roofLoops(low);
    if (!segs?.length || !U.length || !Lw.length) continue;
    const lb = bboxOfLoops([...Lw, ...U]);
    const win = { minX: lb.minX - 2500, maxX: lb.maxX + 2500, minY: lb.minY - 2500, maxY: lb.maxY + 2500 };
    const inWin = (p: Vec2) => p.x >= win.minX && p.x <= win.maxX && p.y >= win.minY && p.y <= win.maxY;
    // 細い実線の水平・垂直線（上の階の中の線は屋根ではない）
    const H: Line[] = [];
    const V: Line[] = [];
    for (const s0 of segs) {
      if (s0.dashed || s0.source !== 'stroke' || s0.width > 0.3) continue;
      const a = { x: s0.a.x + shift.x, y: s0.a.y + shift.y };
      const b = { x: s0.b.x + shift.x, y: s0.b.y + shift.y };
      if (!inWin(a) || !inWin(b)) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 600) continue;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (Math.abs(a.y - b.y) < 2) {
        if (insideLoops({ x: mid.x, y: mid.y + 40 }, U) && insideLoops({ x: mid.x, y: mid.y - 40 }, U)) continue;
        H.push({ c: (a.y + b.y) / 2, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) });
      } else if (Math.abs(a.x - b.x) < 2) {
        if (insideLoops({ x: mid.x + 40, y: mid.y }, U) && insideLoops({ x: mid.x - 40, y: mid.y }, U)) continue;
        V.push({ c: (a.x + b.x) / 2, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
      }
    }
    const dbg = (globalThis as { __DBG_PLAN_ROOF?: (o: unknown) => void }).__DBG_PLAN_ROOF;
    dbg?.({ level: up.level, H, V });
    const fh = findSeams(H);
    const fv = findSeams(V);
    // 縦横どちらにも等間隔の並びがあるのは目地（タイル・デッキの下地）。屋根のはぜは 1 方向
    if (!fh === !fv) continue;
    const seamAxis: 'x' | 'y' = fh ? 'x' : 'y';
    const f = (fh ?? fv)!;
    // 屋根の端の線の候補: はぜと同じ向きの残りの線（長さ 500 以上）
    const edges = f.rest;
    const toXY = (c: number, s: number): Vec2 => (seamAxis === 'x' ? { x: s, y: c } : { x: c, y: s });
    const region = seamRegion(f.seams, f.pitch, edges, (c, s) => insideLoops(toXY(c, s), U));
    dbg?.({ seamAxis, pitch: f.pitch, seams: f.seams, edges, region });
    if (!region.length) continue;
    let rects: Rect[] = region.map((r) => (seamAxis === 'x' ? { minX: r.s0, maxX: r.s1, minY: r.c0, maxY: r.c1 } : { minX: r.c0, maxX: r.c1, minY: r.s0, maxY: r.s1 }));
    // 下の階の上に載っている割合で確かめる（庭のデッキ・駐車場の線を屋根にしない）
    const lowOnly = (p: Vec2) => insideLoops(p, Lw) && !insideLoops(p, U);
    let areaAll = 0;
    let areaOn = 0;
    for (const r of unionRects(rects)) {
      const nx = Math.max(1, Math.round((r.maxX - r.minX) / 300));
      const ny = Math.max(1, Math.round((r.maxY - r.minY) / 300));
      const cell = ((r.maxX - r.minX) / nx) * ((r.maxY - r.minY) / ny);
      for (let i = 0; i < nx; i++)
        for (let j = 0; j < ny; j++) {
          const p = { x: r.minX + ((r.maxX - r.minX) * (i + 0.5)) / nx, y: r.minY + ((r.maxY - r.minY) * (j + 0.5)) / ny };
          if (insideLoops(p, U)) continue;
          areaAll += cell;
          if (lowOnly(p)) areaOn += cell;
        }
    }
    if (areaOn < 2e6 || areaOn < areaAll * 0.4) continue;
    // 軒先の線が下の階の外形のわずかに内側（250mm 以内）なら、外壁の面の外（壁芯から 95mm）まで寄せる
    // （図の屋根の線と壁芯のずれで、屋根と外壁の間に細いすき間の屋根が別にできないように）
    const lx = [...new Set(Lw.flat().map((p) => Math.round(p.x)))];
    const ly = [...new Set(Lw.flat().map((p) => Math.round(p.y)))];
    const snapLo = (v: number, axis: number[]) => {
      const t = axis.filter((q) => v - q > 0 && v - q <= 250).sort((p, q) => p - q)[0];
      return t != null ? t - 95 : v;
    };
    const snapHi = (v: number, axis: number[]) => {
      const t = axis.filter((q) => q - v > 0 && q - v <= 250).sort((p, q) => q - p)[0];
      return t != null ? t + 95 : v;
    };
    rects = rects.map((r) => ({ minX: snapLo(r.minX, lx), maxX: snapHi(r.maxX, lx), minY: snapLo(r.minY, ly), maxY: snapHi(r.maxY, ly) }));
    // 上の階の載る所も足して 1 つの外形にする（3D では上の階の中には掛けない）
    const loops = rectsOutline(unionRects([...rects, ...polygonToRects(U)]));
    const ub = bboxOfLoops(U);
    for (const g of groupLoops(loops)) {
      // 穴（中庭など）の残る形・小さすぎる形は決めない
      if (g.holes.some((h) => Math.abs(polygonArea(h)) > 1e6) || Math.abs(polygonArea(g.outer)) < 4e6) continue;
      // 上の階だけの輪（屋根の線とつながらなかった）は屋根ではない
      if (!rects.some((r) => insideLoops({ x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 }, [g.outer]))) continue;
      out.push({ level: low.level, fromLevel: up.level, loop: g.outer.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })), seam: seamAxis, pitch: Math.round(f.pitch), lines: f.seams.length, anchor: { x: ub.minX, y: ub.minY } });
    }
  }
  return out;
}

/** 図面の辺（上下左右）の方位（真北が図面の上から時計回りに northDeg） */
function compassOf(side: RoofHigh, northDeg: number): string {
  const a = (northDeg * Math.PI) / 180;
  const nv = { x: Math.sin(a), y: -Math.cos(a) };
  const ev = { x: -nv.y, y: nv.x };
  const sv = { n: { x: 0, y: -1 }, s: { x: 0, y: 1 }, e: { x: 1, y: 0 }, w: { x: -1, y: 0 } }[side];
  const dn = sv.x * nv.x + sv.y * nv.y;
  const de = sv.x * ev.x + sv.y * ev.y;
  return Math.abs(dn) >= Math.abs(de) ? (dn > 0 ? '北' : '南') : de > 0 ? '東' : '西';
}

/**
 * 読んだ屋根の線を、屋根の手直し（RoofPatch。source = 'plan'、loop = 軒先の外形）として入れる。
 * 高い側は、はぜの向きで上の階のある側。立面図から読んだ同じ下屋の掛け方があれば、その高い側（同じ軸のとき）と勾配を使う。
 * 手で描いた屋根がすでにある階は触らない。返り値: 入れた数と、読み込み結果に出す文
 */
export function applyPlanRoofs(model: { floors: Floor[]; roofPatches?: RoofPatch[] }, roofs: PlanRoof[], northDeg: number): { added: number; notes: string[] } {
  const keep = (model.roofPatches ?? []).filter((p) => p.source !== 'plan');
  const added: RoofPatch[] = [];
  const notes: string[] = [];
  for (const r of roofs) {
    const up = model.floors.find((f) => f.level === r.fromLevel);
    const low = model.floors.find((f) => f.level === r.level);
    if (!up || !low) continue;
    if (keep.some((p) => p.level === r.level && (p.loop || p.rect))) continue;
    const U = roofLoops(up);
    if (!U.length) continue;
    const ub = bboxOfLoops(U);
    // 読んだあとに上の階を動かしていたら（重ね位置の検算）、屋根の線も同じだけ動かす
    const dx = ub.minX - r.anchor.x;
    const dy = ub.minY - r.anchor.y;
    const loop = r.loop.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    const b = bboxOfLoops([loop]);
    // 高い側: はぜの向きで、上の階のある側
    const d = r.seam === 'x' ? (ub.minX + ub.maxX) / 2 - (b.minX + b.maxX) / 2 : (ub.minY + ub.maxY) / 2 - (b.minY + b.maxY) / 2;
    const elev = keep.find((p) => p.level === r.level && p.source === 'elevation' && p.kind === 'shed' && insideLoops(p.at, [loop]));
    const sameAxis = (h?: RoofHigh) => !!h && (r.seam === 'x' ? h === 'e' || h === 'w' : h === 'n' || h === 's');
    let high: RoofHigh | undefined = sameAxis(elev?.high) ? elev!.high : undefined;
    if (!high && Math.abs(d) >= 300) high = r.seam === 'x' ? (d > 0 ? 'e' : 'w') : d > 0 ? 's' : 'n';
    if (!high) {
      notes.push(`${r.fromLevel}階の平面図に${r.level}階の屋根の線（はぜ ${r.lines} 本）がありますが、流れの向きを決められないため、屋根は今までどおりの推定です（3D・方眼の「屋根」の道具で直せます）`);
      continue;
    }
    // 目印の点: 上の階の載らない所の中（外形の頂点から少し内へ入った点）
    const at = (() => {
      const cx = (b.minX + b.maxX) / 2;
      const cy = (b.minY + b.maxY) / 2;
      for (const p of loop) {
        const L = Math.hypot(cx - p.x, cy - p.y) || 1;
        const q = { x: p.x + ((cx - p.x) / L) * 400, y: p.y + ((cy - p.y) / L) * 400 };
        if (insideLoops(q, [loop]) && !insideLoops(q, U)) return { x: Math.round(q.x), y: Math.round(q.y) };
      }
      return { x: Math.round(cx), y: Math.round(cy) };
    })();
    added.push({ id: `P${r.level}-${added.length + 1}`, level: r.level, at, loop, kind: 'shed', high, ...(elev?.pitch != null ? { pitch: elev.pitch } : {}), source: 'plan' });
    const size = `${((b.maxX - b.minX) / 1000).toFixed(1)} × ${((b.maxY - b.minY) / 1000).toFixed(1)} m`;
    notes.push(
      `${r.fromLevel}階の平面図に描かれた屋根の線（はぜ ${r.lines} 本・間隔 ${r.pitch}mm）から、${r.level}階の屋根の範囲（${size}）と流れの向きを読みました（${compassOf(high, northDeg)}が高い片流れ。高い側は${sameAxis(elev?.high) ? '立面図から' : '上の階のある側と見ています'}）。勾配は${elev?.pitch != null ? '立面図の値' : '平面図に無いので推定'}です（3D・方眼の「屋根」の道具で直せます）`,
    );
  }
  if (added.length || keep.length !== (model.roofPatches ?? []).length) {
    const next = [...keep, ...added];
    if (next.length) model.roofPatches = next;
    else delete model.roofPatches;
  }
  return { added: added.length, notes };
}
