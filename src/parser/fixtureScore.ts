/**
 * 水まわりの設備（便器・浴槽・洗面・洗濯機・キッチン）を、複数の弱い手がかりの点数で読む（チケット 52）。
 *
 * これまでの読み（symbols.ts・context.ts・wetSymbols.ts・basinSymbols.ts…）は、「この長さの線がこの並び」のような、
 * 部品集ごとの描き方に合わせた決まりの足し算だった。初めての図面では描き方が違い、65% しか読めなかった。
 * ここでは、どの描き方にも共通する弱い手がかりだけを使い、合計の点数で決める:
 *   - 部屋の名前・種類（便所に便器、UB に浴槽、脱衣・ランドリーに洗濯機）
 *   - 室内での置かれ方（背が壁に付く・台の上にある・部屋の向きに沿う。斜めの部屋はその向きで見る）
 *   - 大きさの範囲（外れるほど点が下がる。1 つの寸法に決め打ちしない）
 *   - 形の特徴（中心のまわりを囲む輪か・丸みがあるか・先がすぼまるか・対角線があるか）
 *   - 文字（「洗濯機」「熱交換気」など）
 * 点が足りないものは置かない。四角だけで描いてあって決め手が無い物は「要確認」に出す。
 *
 * 切り替え: __NO_SCORE_TOILET / __NO_SCORE_BATH / __NO_SCORE_WASHER / __NO_SCORE_BASIN / __NO_SCORE_KITCHEN（前の読みだけに戻す）
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { coverage, mergeAxisLines } from './lineSofas';
import { DIRS, chainsOf, clusterShapes, frameOf, linesInRoom, rayToEdge, lineAngles, roomAngles, segLen, shapeOf, tipWidth, type Frame, type Shape, type ShapeArc, type ShapeSeg } from './fixtureShapes';

export interface Hit {
  kind: 'toilet' | 'bath' | 'washstand' | 'washer';
  score: number;
  /** 背の中央（図面の座標） */
  at: Vec2;
  /** 部屋側の向き（図面の座標） */
  inward: Vec2;
  /** 中心・大きさ */
  c: Vec2;
  along: number;
  depth: number;
  why: string;
  /** 洗面: 載っている台の、並びの向きの範囲（背を後ろにした右向きが正。at からの mm） */
  top?: [number, number];
  /** 洗面: 丸み・水栓などの決め手があるか */
  firm?: boolean;
  /** 部屋の名前の点を除いた、形・置かれ方だけの点 */
  shape?: number;
  /** 洗面: 台の線が無くても、壁に付いた 1 台の洗面化粧台と言える形か */
  unit?: boolean;
  /** 洗面: 中の小さな形（水栓・排水口）の数、ひと回り小さい槽があるか */
  small?: number;
  nest?: boolean;
  /** 線の丸み・輪のとじ具合（fixtureShapes の Shape） */
  curve?: number;
  ring?: number;
  /** 洗濯機: ×印の線があるか・「洗濯機」などの字があるか */
  cross?: boolean;
  word?: boolean;
}
/** 範囲の中なら 1、外れるほど下がる（lo−slack・hi＋slack で 0） */
const band = (v: number, lo: number, hi: number, slack: number) => (v < lo ? Math.max(0, 1 - (lo - v) / slack) : v > hi ? Math.max(0, 1 - (v - hi) / slack) : 1);
const nameOf = (r: Room) => r.name.normalize('NFKC');
const TOILET_NAME = /トイレ|便所|便室|W\.?C|toilet|手洗い?$/i;
const vec = (f: Frame, d: Vec2) => {
  const o = f.back({ x: 0, y: 0 });
  const p = f.back(d);
  return { x: p.x - o.x, y: p.y - o.y };
};

/** traced: 画像から起こした線。文字や設備どうしの重なりで輪郭が切れているので、離れた線まで 1 つの記号に寄せて見る */
export function scoreToilets(room: Room, segs: ShapeSeg[], arcs: ShapeArc[], traced = false): Hit[] {
  const nm = TOILET_NAME.test(nameOf(room));
  const prior = room.type === 'toilet' ? 2 : nm ? 1.5 : room.type === 'washroom' ? 0 : -1;
  const out: Hit[] = [];
  for (const deg of roomAngles(room)) {
    const f = frameOf(deg);
    const poly = room.polygon.map(f.to);
    const ls = linesInRoom(room, segs, arcs, f, 45).filter((s) => segLen(s) <= 800);
    const chains = chainsOf(ls);
    const cl = [...clusterShapes(chains, 12, 880), ...chains.map(shapeOf), ...(traced ? clusterShapes(chains, 90, 880) : [])];
    for (const s of cl) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      if (Math.min(w, h) < 280 || Math.max(w, h) > 900 || Math.max(w, h) < (traced ? 440 : 480)) continue;
      const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
      for (const back of DIRS) {
        const horiz = back.x !== 0;
        const W = horiz ? h : w;
        const D = horiz ? w : h;
        if (D < W) continue;
        const e = { x: c.x + (back.x * w) / 2, y: c.y + (back.y * h) / 2 };
        const gap = rayToEdge(poly, e, back);
        const front = { x: -back.x, y: -back.y };
        const tip = tipWidth(s, front, 0.05);
        const tail = tipWidth(s, back, 0.12);
        const f1 = band(W, 330, 480, 110);
        const f2 = band(D, 560, 800, 120);
        const f3 = gap <= 260 ? 1 : gap <= 500 ? 0.4 : -1;
        const f4 = tip < 0.55 ? 1 : tip < 0.75 ? 0.6 : -1;
        const f5 = tail >= 0.6 ? 0.5 : 0;
        const f6 = s.ring >= 0.8 ? 1 : s.ring >= 0.6 ? 0.3 : -1;
        const f7 = band(s.curve, 0.12, 0.9, 0.1);
        const score = prior + f1 + f2 + f3 + f4 + f5 + f6 + f7;
        out.push({ kind: 'toilet', score, at: f.back({ x: e.x + back.x * Math.max(0, Math.min(gap, 260) - 65), y: e.y + back.y * Math.max(0, Math.min(gap, 260) - 65) }), inward: vec(f, front), c: f.back(c), along: W, depth: D, why: `W${Math.round(W)} D${Math.round(D)} gap${Math.round(gap)} tip${tip.toFixed(2)} tail${tail.toFixed(2)} ring${s.ring.toFixed(2)} curve${s.curve.toFixed(2)}` });
      }
    }
  }
  return out.sort((p, q) => q.score - p.score);
}

/**
 * 画像から起こした線の浴槽: 輪郭は切れ切れで、まわりの洗い場の枠とも近い。向かい合う 2 つの丸みを両端とみなし、
 * その四角の縁に沿う線だけを集めて 1 つの形にする
 */
function tubPairs(chains: ShapeSeg[][]): Shape[] {
  const all = chains.map(shapeOf);
  const round = all.filter((s) => s.curve >= 0.45 && Math.max(s.maxX - s.minX, s.maxY - s.minY) >= 200).slice(0, 60);
  const out: Shape[] = [];
  for (let i = 0; i < round.length; i++)
    for (let j = i + 1; j < round.length; j++) {
      const [p, q] = [round[i], round[j]];
      const b = { minX: Math.min(p.minX, q.minX), minY: Math.min(p.minY, q.minY), maxX: Math.max(p.maxX, q.maxX), maxY: Math.max(p.maxY, q.maxY) };
      const [w, h] = [b.maxX - b.minX, b.maxY - b.minY];
      const [L, S] = [Math.max(w, h), Math.min(w, h)];
      if (L < 950 || L > 1800 || S < 450 || S > 1000) continue;
      const on = (v: { x: number; y: number }) => v.x > b.minX - 40 && v.x < b.maxX + 40 && v.y > b.minY - 40 && v.y < b.maxY + 40 && Math.min(v.x - b.minX, b.maxX - v.x, v.y - b.minY, b.maxY - v.y) < 130;
      const segs = [...new Set([...p.segs, ...q.segs, ...chains.flat().filter((g) => on(g.a) && on(g.b))])];
      const s = shapeOf(segs);
      if (Math.max(s.maxX - s.minX, s.maxY - s.minY) <= 1800) out.push(s);
    }
  return out;
}

const BATH_NAME = /UB|浴|バス|風呂|bath/i;
export function scoreBaths(room: Room, segs: ShapeSeg[], arcs: ShapeArc[], traced = false): Hit[] {
  const prior = room.type === 'bath' || BATH_NAME.test(nameOf(room)) ? 2 : -1;
  const out: Hit[] = [];
  for (const deg of roomAngles(room)) {
    const f = frameOf(deg);
    const poly = room.polygon.map(f.to);
    const ls = linesInRoom(room, segs, arcs, f, 45);
    const chains = chainsOf(ls);
    const cl = [...chains.map(shapeOf), ...clusterShapes(chains, 4, 1750), ...(traced ? tubPairs(chains) : [])];
    for (const s of cl) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      const L = Math.max(w, h);
      const S = Math.min(w, h);
      if (L < 950 || L > 1800 || S < 450 || S > 1000) continue;
      const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
      for (const back of DIRS) {
        const horiz = back.x !== 0;
        if ((horiz ? h : w) !== L) continue;
        const e = { x: c.x + (back.x * w) / 2, y: c.y + (back.y * h) / 2 };
        const gap = rayToEdge(poly, e, back);
        const f1 = band(L, 1100, 1650, 150);
        const f2 = band(S, 520, 850, 120);
        const f3 = band(L / S, 1.4, 2.8, 0.3);
        const f4 = gap <= 260 ? 1 : gap <= 420 ? 0.3 : -1;
        const f5 = s.ring >= 0.9 ? 1 : s.ring >= 0.75 ? 0.5 : -1;
        const f6 = s.curve > 0.04 ? 1 : -1;
        const score = prior + f1 + f2 + f3 + f4 + f5 + f6 + (S / 1000) * 0.5 - gap / 4000;
        out.push({ kind: 'bath', score, curve: s.curve, ring: s.ring, at: f.back({ x: e.x + back.x * Math.max(0, gap - 60), y: e.y + back.y * Math.max(0, gap - 60) }), inward: vec(f, { x: -back.x, y: -back.y }), c: f.back(c), along: L, depth: S, why: `L${Math.round(L)} S${Math.round(S)} gap${Math.round(gap)} ring${s.ring.toFixed(2)} curve${s.curve.toFixed(2)}` });
      }
    }
  }
  return out.sort((p, q) => q.score - p.score);
}

const WASH_NAME = /洗面|手洗|脱衣|パウダー|ユーティリティ/;
const WASH_SOFT = /ランドリ|洗濯|家事|トイレ|便所|WC|土間|バックヤード/i;
export function scoreBasins(room: Room, segs: ShapeSeg[], arcs: ShapeArc[]): Hit[] {
  const nm = nameOf(room);
  const prior = WASH_NAME.test(nm) && !(/脱衣/.test(nm) && !/洗面/.test(nm)) ? 2 : /脱衣/.test(nm) ? 1 : room.type === 'washroom' || room.type === 'toilet' || room.type === 'hall' || WASH_SOFT.test(nm) ? 1 : room.type === 'entrance' || room.type === 'other' || room.type === 'storage' ? 0 : -1;
  const out: Hit[] = [];
  for (const deg of roomAngles(room)) {
    const f = frameOf(deg);
    const poly = room.polygon.map(f.to);
    const ls = linesInRoom(room, segs, arcs, f, 45);
    const solid = ls.filter((s) => !s.dashed);
    const ax = mergeAxisLines(solid, 30, 30);
    const chains = chainsOf(solid);
    const shapes = chains.map(shapeOf);
    const cl = [...shapes, ...clusterShapes(chains, 4, 950)];
    for (const s of cl) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      const L = Math.max(w, h);
      const S = Math.min(w, h);
      if (L < 240 || L > 950 || S < 130 || S > 580 || s.ring < 0.7) continue;
      const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
      const inner = shapes.filter((q) => q.segs !== s.segs && q.minX > s.minX - 40 && q.maxX < s.maxX + 40 && q.minY > s.minY - 80 && q.maxY < s.maxY + 80 && q.maxX - q.minX < w * 0.98 + 1 && q.maxY - q.minY < h * 0.98 + 1);
      const small = inner.filter((q) => Math.max(q.maxX - q.minX, q.maxY - q.minY) <= 230).length;
      const nest = inner.some((q) => q.maxX - q.minX > w * 0.55 && q.maxY - q.minY > h * 0.5 && q.ring > 0.8);
      // ×印（対角の長い線）
      const cross = solid.filter((q) => segLen(q) > S * 0.6 && Math.min(Math.abs(q.a.x - q.b.x), Math.abs(q.a.y - q.b.y)) > segLen(q) * 0.3 && q.a.x > s.minX - 30 && q.b.x > s.minX - 30 && q.a.x < s.maxX + 30 && q.b.x < s.maxX + 30 && q.a.y > s.minY - 30 && q.b.y > s.minY - 30 && q.a.y < s.maxY + 30 && q.b.y < s.maxY + 30).length;
      for (const back of DIRS) {
        const horiz = back.x !== 0; // 背が左右
        const W = horiz ? h : w;
        const D = horiz ? w : h;
        if (W < D * 0.72) continue;
        const e = { x: c.x + (back.x * w) / 2, y: c.y + (back.y * h) / 2 };
        const gap = rayToEdge(poly, e, back);
        if (gap > 520) continue;
        // 台の前の線: ボウルの前（0〜260）にある、背に平行な線がボウルの幅を覆う
        const par = horiz ? ax.v : ax.h;
        const lo = horiz ? s.minY : s.minX;
        const hi = horiz ? s.maxY : s.maxX;
        const fr = horiz ? (back.x > 0 ? s.minX : s.maxX) : back.y > 0 ? s.minY : s.maxY;
        const sg = horiz ? -back.x : -back.y;
        const front = par.filter((l) => (l.c - fr) * sg > 12 && (l.c - fr) * sg <= 260 && coverage(par, l.c, lo, hi, 20) > 0.95).map((l) => (l.c - fr) * sg);
        const cnt = front.length > 0;
        const line = par.filter((l) => (l.c - fr) * sg > 12 && (l.c - fr) * sg <= 260 && l.a <= lo + 20 && l.b >= hi - 20).sort((p, q) => q.b - q.a - (p.b - p.a))[0];
        const run = line ? line.b - line.a : 0;
        const depth = gap + D + (cnt ? Math.min(...front) : 0);
        const g1 = gap <= 330 ? 1 : 0;
        const g2 = cnt && depth >= 330 && depth <= 800 ? 1.2 : 0;
        const g3 = small >= 1 && small <= 12 ? 1 : small ? 0.3 : 0;
        const g4 = s.curve > 0.08 && s.curve < 0.97 ? 1 : 0;
        const g5 = nest ? 0.7 : 0;
        const g6 = band(W, 330, 700, 120);
        const g7 = band(D, 200, 480, 80);
        const g8 = s.ring >= 0.9 ? 0.8 : 0;
        const g9 = cross >= 2 ? -3 : 0;
        // 椅子（座と背がほぼ真四角で、線の多くが曲線。台が無い）
        const g10 = !cnt && s.curve > 0.6 && Math.min(W, D) >= 485 && W < D * 1.25 ? -2 : 0;
        const score = prior + g1 + g2 + g3 + g4 + g5 + g6 + g7 + g8 + g9 + g10;
        // 並びの向き（背を後ろにして右 = rot の along）で見た台の範囲
        const mid = (lo + hi) / 2;
        const dirA = horiz ? back.x : -back.y; // along = (inward.y, −inward.x)
        const top: [number, number] | undefined = line ? (dirA > 0 ? [line.a - mid, line.b - mid] : [mid - line.b, mid - line.a]) : undefined;
        out.push({ kind: 'washstand', score, shape: score - prior, small, nest, curve: s.curve, ring: s.ring, unit: W >= 600 && small >= 3 && gap <= 120 && s.ring >= 0.95 && s.curve > 0.08, top, firm: g3 >= 1 || g4 > 0 || g5 > 0, at: f.back({ x: e.x + back.x * Math.max(0, gap - 65), y: e.y + back.y * Math.max(0, gap - 65) }), inward: vec(f, { x: -back.x, y: -back.y }), c: f.back(c), along: W, depth: D, why: `W${Math.round(W)} D${Math.round(D)} gap${Math.round(gap)} 台${cnt ? Math.round(depth) + 'x' + Math.round(run) : '-'} 小${small} 入${nest ? 1 : 0} x${cross} ring${s.ring.toFixed(2)} curve${s.curve.toFixed(2)}` });
      }
    }
  }
  return out.sort((p, q) => q.score - p.score);
}

/**
 * 同じ大きさの楕円・丸が 3 つ以上、1 列に並んでいるうちの 1 つか（水栓も排水口も描かれていない置物・置き家具）。
 * 2 つ並びの洗面ボウルはふつうなので、3 つから。部屋の境をまたいで並ぶことがあるので、部屋の形では切らない
 */
export function inOvalRow(h: Hit, segs: ShapeSeg[], arcs: ShapeArc[]): boolean {
  const R = 2600;
  const zone = { polygon: [{ x: h.c.x - R, y: h.c.y - R }, { x: h.c.x + R, y: h.c.y - R }, { x: h.c.x + R, y: h.c.y + R }, { x: h.c.x - R, y: h.c.y + R }] } as Room;
  const all = chainsOf(linesInRoom(zone, segs, arcs, frameOf(0), 0).filter((q) => !q.dashed)).map(shapeOf);
  const mid = (q: Shape) => ({ x: (q.minX + q.maxX) / 2, y: (q.minY + q.maxY) / 2 });
  const size = (q: Shape) => [q.maxX - q.minX, q.maxY - q.minY];
  const ovals = all.filter((q) => q.curve > 0.55 && q.ring > 0.9 && Math.min(...size(q)) >= 200);
  const me = ovals.find((q) => Math.hypot(mid(q).x - h.c.x, mid(q).y - h.c.y) < 60);
  if (!me) return false;
  // 中に水栓・排水口などの小さな形があれば、ボウル
  if (all.some((q) => q !== me && q.minX > me.minX && q.maxX < me.maxX && q.minY > me.minY && q.maxY < me.maxY && Math.max(...size(q)) < 230 && Math.max(...size(q)) > 15)) return false;
  const same = ovals.filter((q) => q !== me && size(q).every((v, i) => Math.abs(v - size(me)[i]) < 40));
  const row = (k: 'x' | 'y') => same.filter((q) => Math.abs(mid(q)[k] - mid(me)[k]) < 60).length;
  return Math.max(row('x'), row('y')) >= 2;
}

/** 四角の 2 本の対角線が、斜めの線（破線でも）でどれだけ描かれているか（0〜1。2 本のうち少ない方） */
export function crossOf(s: Shape): number {
  const at = (p: Vec2, q: Vec2) => {
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    const u = { x: (q.x - p.x) / L, y: (q.y - p.y) / L };
    let on = 0;
    for (let i = 1; i < 24; i++) {
      const m = { x: p.x + (u.x * L * i) / 24, y: p.y + (u.y * L * i) / 24 };
      if (s.segs.some((g) => {
        const l = segLen(g);
        if (l < 8 || Math.abs((g.b.x - g.a.x) * u.y - (g.b.y - g.a.y) * u.x) > l * 0.12) return false;
        const t = Math.max(-0.5 * 60 / l, Math.min(1 + (0.5 * 60) / l, ((m.x - g.a.x) * (g.b.x - g.a.x) + (m.y - g.a.y) * (g.b.y - g.a.y)) / (l * l)));
        return Math.hypot(g.a.x + (g.b.x - g.a.x) * t - m.x, g.a.y + (g.b.y - g.a.y) * t - m.y) < 25;
      })) on++;
    }
    return on / 23;
  };
  return Math.min(at({ x: s.minX, y: s.minY }, { x: s.maxX, y: s.maxY }), at({ x: s.minX, y: s.maxY }, { x: s.maxX, y: s.minY }));
}
const LAUNDRY = /ランドリ|洗濯|脱衣|家事|ユーティリティ|洗面/;
const NOT_WASHER_TEXT = /換気|熱交|給湯|室外|エコキュート|蓄電|分電|PS|点検|収納|棚|冷|TV|AC|エアコン/i;
const WASHER_TEXT = /洗濯|乾燥|乾太|ドラム|^洗$|^W$|^洗$/;
/**
 * ×印の四角（洗濯機置場）を、対角線 2 本だけから見つける。
 * 破線・配線の記号・並べて描いた隣の四角・柱の線に輪郭がつながっていると、線のまとまりとしては拾えなかった（チケット 67）。
 * 同じ中心で直交する、長さの同じ対角線（切れていても全長の 6 割以上が描かれている）で、囲む四角が 58〜86cm。切り替え: globalThis.__NO_CROSS_WASHER
 */
export function crossBoxes(ls: { a: Vec2; b: Vec2 }[], words: Vec2[] = []): { c: Vec2; w: number; h: number; on: number }[] {
  if ((globalThis as { __NO_CROSS_WASHER?: boolean }).__NO_CROSS_WASHER) return [];
  const dashOk = !(globalThis as { __NO_CROSS_DASH?: boolean }).__NO_CROSS_DASH;
  /** 同じ直線の上の線（k = 傾きの符号） */
  const groups: { k: 1 | -1; ux: number; uy: number; o: number; spans: [number, number][] }[] = [];
  const longFirst = ls.map((s) => ({ s, l: Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) })).filter((q) => q.l >= (dashOk ? 24 : 40)).sort((p, q) => q.l - p.l);
  for (const { s, l } of longFirst) {
    let [ux, uy] = [(s.b.x - s.a.x) / l, (s.b.y - s.a.y) / l];
    if (Math.abs(ux) < 0.62 || Math.abs(uy) < 0.62) continue; // 45°±7°
    if (ux < 0) [ux, uy] = [-ux, -uy];
    const k = uy > 0 ? 1 : -1;
    const g = groups.find((q) => q.k === k && [s.a, s.b].every((p) => Math.abs(-p.x * q.uy + p.y * q.ux - q.o) < 14));
    const at = g ?? { k: k as 1 | -1, ux, uy, o: -s.a.x * uy + s.a.y * ux, spans: [] as [number, number][] };
    if (!g) groups.push(at);
    const t = [s.a, s.b].map((p) => p.x * at.ux + p.y * at.uy).sort((p, q) => p - q);
    at.spans.push([t[0], t[1]]);
  }
  const lines = groups.flatMap((g) => {
    // 190mm までの切れ目（破線・記号の下）はひと続き
    const sp = g.spans.sort((p, q) => p[0] - q[0]);
    const runs: { t0: number; t1: number; on: number; n: number; max: number; hidden: number }[] = [];
    /** 「洗」などの字で消えた切れ目（字の中心が、切れ目の真ん中のそば） */
    const under = (a: number, b: number) => dashOk && b - a <= 480 && words.some((w) => Math.hypot(w.x - (((a + b) / 2) * g.ux - g.o * g.uy), w.y - (((a + b) / 2) * g.uy + g.o * g.ux)) < 160);
    for (const [a, b] of sp) {
      const r = runs[runs.length - 1];
      const hid = r && a - r.t1 > 190 && under(r.t1, a);
      if (r && (a - r.t1 <= 190 || hid)) {
        r.on += Math.max(0, b - Math.max(a, r.t1));
        if (hid) r.hidden += a - r.t1;
        r.t1 = Math.max(r.t1, b);
        r.n++;
        r.max = Math.max(r.max, b - a);
      } else runs.push({ t0: a, t1: b, on: b - a, n: 1, max: b - a, hidden: 0 });
    }
    // 破線（短い線が 5 本以上）は、線と切れ目が半々のことがある
    const need = (r: (typeof runs)[number]) => (r.t1 - r.t0 - r.hidden) * (dashOk && r.n >= 5 && r.max <= 130 ? 0.42 : 0.6);
    return runs.filter((r) => r.t1 - r.t0 >= 800 && r.t1 - r.t0 <= 1240 && r.on >= need(r)).map((r) => {
      const p = (t: number) => ({ x: t * g.ux - g.o * g.uy, y: t * g.uy + g.o * g.ux });
      return { k: g.k, a: p(r.t0), b: p(r.t1), on: r.on / (r.t1 - r.t0) };
    });
  });
  const out: { c: Vec2; w: number; h: number; on: number }[] = [];
  for (const p of lines)
    for (const q of lines) {
      if (p.k !== 1 || q.k !== -1) continue;
      const box = (l: typeof p) => ({ x0: Math.min(l.a.x, l.b.x), x1: Math.max(l.a.x, l.b.x), y0: Math.min(l.a.y, l.b.y), y1: Math.max(l.a.y, l.b.y) });
      const [m, n] = [box(p), box(q)];
      if (Math.max(Math.abs(m.x0 - n.x0), Math.abs(m.x1 - n.x1), Math.abs(m.y0 - n.y0), Math.abs(m.y1 - n.y1)) > 45) continue;
      const w = m.x1 - m.x0;
      const h = m.y1 - m.y0;
      if (Math.min(w, h) < 580 || Math.max(w, h) > 860) continue;
      out.push({ c: { x: (m.x0 + m.x1) / 2, y: (m.y0 + m.y1) / 2 }, w, h, on: Math.min(p.on, q.on) });
    }
  return out;
}

export function scoreWashers(room: Room, segs: ShapeSeg[], arcs: ShapeArc[], texts: { str: string; x: number; y: number }[], besideBath = false): Hit[] {
  const nm = nameOf(room);
  const prior = LAUNDRY.test(nm) || room.type === 'washroom' ? 2 : -1;
  const out: Hit[] = [];
  for (const deg of roomAngles(room)) {
    const f = frameOf(deg);
    const poly = room.polygon.map(f.to);
    const ls = linesInRoom(room, segs, arcs, f, 35);
    const chains = chainsOf(ls);
    const cl = [...chains.map(shapeOf), ...clusterShapes(chains, 12, 900), ...clusterShapes(chains, 45, 900)];
    for (const s of cl) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      const L = Math.max(w, h);
      const S = Math.min(w, h);
      if (L < 480 || L > 900 || S < 440) continue;
      const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
      const cr = crossOf(s);
      const q = f.back(c);
      const words = texts.filter((t) => Math.abs(t.x - q.x) < L / 2 && Math.abs(t.y - q.y) < L / 2).map((t) => t.str.normalize('NFKC'));
      const good = words.some((t) => WASHER_TEXT.test(t));
      const bad = !good && words.some((t) => NOT_WASHER_TEXT.test(t));
      for (const back of DIRS) {
        const e = { x: c.x + (back.x * w) / 2, y: c.y + (back.y * h) / 2 };
        const gap = rayToEdge(poly, e, back);
        const g1 = gap <= 220 ? 1 : gap <= 400 ? 0.4 : -1;
        const g2 = band(L, 580, 820, 80) + band(S / L, 0.82, 1, 0.12);
        const g3 = cr > 0.75 ? 2 : cr > 0.45 ? 1.2 : 0;
        const g4 = s.ring >= 0.9 ? 1 : s.ring >= 0.7 ? 0.4 : -1;
        const g5 = good ? 2 : bad ? -4 : 0;
        const g6 = cr <= 0.45 && s.curve > 0.03 && s.curve < 0.3 ? 0.8 : 0;
        const score = prior + g1 + g2 + g3 + g4 + g5 + g6;
        out.push({ kind: 'washer', score, shape: score - prior, cross: cr > 0.45, word: good, curve: s.curve, at: f.back({ x: e.x + back.x * Math.max(0, gap - 65), y: e.y + back.y * Math.max(0, gap - 65) }), inward: vec(f, { x: -back.x, y: -back.y }), c: q, along: back.x ? h : w, depth: back.x ? w : h, why: `L${Math.round(L)} S${Math.round(S)} gap${Math.round(gap)} ×${cr.toFixed(2)} ring${s.ring.toFixed(2)} curve${s.curve.toFixed(2)} 字${good ? '+' : bad ? '-' : '0'}` });
      }
    }
    // 対角線 2 本だけから見つけた×印の四角（洗濯の部屋の壁ぎわだけ。居室の天井の点検口・吹抜の印と紛れるので）
    if (prior > 0 || besideBath)
      for (const b of crossBoxes(ls, texts.filter((t) => WASHER_TEXT.test(t.str.normalize('NFKC'))).map(f.to))) {
        const q = f.back(b.c);
        const words = texts.filter((t) => Math.abs(t.x - q.x) < b.w / 2 && Math.abs(t.y - q.y) < b.h / 2).map((t) => t.str.normalize('NFKC'));
        const good = words.some((t) => WASHER_TEXT.test(t));
        if (!good && words.some((t) => NOT_WASHER_TEXT.test(t))) continue;
        for (const back of DIRS) {
          const e = { x: b.c.x + (back.x * b.w) / 2, y: b.c.y + (back.y * b.h) / 2 };
          const gap = rayToEdge(poly, e, back);
          if (gap > 220) continue;
          const score = 7 + (good ? 2 : 0) - gap / 1000;
          out.push({ kind: 'washer', cross: true, score, shape: score - prior, at: f.back({ x: e.x + back.x * Math.max(0, gap - 65), y: e.y + back.y * Math.max(0, gap - 65) }), inward: vec(f, { x: -back.x, y: -back.y }), c: q, along: back.x ? b.h : b.w, depth: back.x ? b.w : b.h, why: `対角線 ${Math.round(b.w)}×${Math.round(b.h)} 描かれた割合${b.on.toFixed(2)} gap${Math.round(gap)}` });
        }
      }
  }
  return out.sort((p, q) => q.score - p.score);
}

export interface Stove {
  c: Vec2;
  n: number;
  /** 並んだ口の広がり */
  size: number;
  room: Room;
}
/** コンロ: 直径 110〜330 の丸が 2〜4 個、650 以内に集まる（丸の描き方・枠の有無は問わない） */
export function findStoves(room: Room, segs: ShapeSeg[], arcs: ShapeArc[]): Stove[] {
  const f = frameOf(0);
  const ls = linesInRoom(room, segs, arcs, f, 45).filter((s) => segLen(s) < 260);
  const rounds: { x: number; y: number; d: number }[] = [];
  for (const s of chainsOf(ls, 4).map(shapeOf)) {
    const w = s.maxX - s.minX;
    const h = s.maxY - s.minY;
    if (Math.max(w, h) < 105 || Math.max(w, h) > 340 || Math.min(w, h) < Math.max(w, h) * 0.85 || s.ring < 0.64 || s.segs.length < 6) continue;
    const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
    // 円の上に乗っている（植物・椅子の背ではない）
    const r = (w + h) / 4;
    if (!s.segs.every((q) => Math.abs(Math.hypot(q.a.x - c.x, q.a.y - c.y) - r) < r * 0.14)) continue;
    const same = rounds.find((o) => Math.hypot(o.x - c.x, o.y - c.y) < 40);
    if (same) same.d = Math.max(same.d, 2 * r);
    else rounds.push({ ...c, d: 2 * r });
  }
  const out: Stove[] = [];
  const used = new Set<number>();
  rounds.forEach((_, i) => {
    if (used.has(i)) return;
    const g = [i];
    for (const a of g) rounds.forEach((q, k) => {
      if (!g.includes(k) && Math.hypot(q.x - rounds[a].x, q.y - rounds[a].y) < 430) g.push(k);
    });
    g.forEach((k) => used.add(k));
    if (g.length < 2 || g.length > 5) return;
    const xs = g.map((k) => rounds[k].x);
    const ys = g.map((k) => rounds[k].y);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (size < 120 || size > 650) return;
    out.push({ c: { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 }, n: g.length, size, room });
  });
  return out;
}

/** 台: 記号を挟む 2 本の平行な線（片方は壁でもよい）。u = 長手、v = 奥行の向き（部屋の向きの座標） */
export interface Strip {
  vertical: boolean;
  /** 奥行の向きの 2 本の位置（小さい方・大きい方）と、長手の範囲 */
  c0: number;
  c1: number;
  a: number;
  b: number;
  /** 奥行の両側の壁まで（壁ぎわなら小さい） */
  wall0: number;
  wall1: number;
}
export function stripAround(ax: { h: { c: number; a: number; b: number }[]; v: { c: number; a: number; b: number }[] }, poly: Vec2[], s: { minX: number; minY: number; maxX: number; maxY: number }, stoveLike = false): Strip | null {
  const found: (Strip & { L: number })[] = [];
  const c = { x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 };
  for (const vertical of [true, false]) {
    const par = vertical ? ax.v : ax.h;
    const [lo, hi, u0, u1] = vertical ? [s.minX, s.maxX, s.minY, s.maxY] : [s.minY, s.maxY, s.minX, s.maxX];
    const long = par.filter((l) => l.b - l.a >= 1000 && l.a <= u0 + 40 && l.b >= u1 - 40);
    const w0 = rayToEdge(poly, vertical ? { x: s.minX, y: c.y } : { x: c.x, y: s.minY }, vertical ? { x: -1, y: 0 } : { x: 0, y: -1 });
    const w1 = rayToEdge(poly, vertical ? { x: s.maxX, y: c.y } : { x: c.x, y: s.maxY }, vertical ? { x: 1, y: 0 } : { x: 0, y: 1 });
    type Side = { c: number; a: number; b: number; wall: boolean };
    const reach = stoveLike ? 650 : 430;
    const side = (sg: 1 | -1): Side | null => {
      const e = sg < 0 ? lo : hi;
      const w = sg < 0 ? w0 : w1;
      const ls = long.filter((l) => (l.c - e) * sg > -15 && (l.c - e) * sg <= reach).sort((p, q) => (p.c - q.c) * sg);
      if (ls[0] && (ls[0].c - e) * sg < w - 95) return { c: ls[0].c, a: ls[0].a, b: ls[0].b, wall: false };
      if (w <= reach) return { c: e + sg * Math.max(0, w - 60), a: -Infinity, b: Infinity, wall: true };
      return ls[0] ? { c: ls[0].c, a: ls[0].a, b: ls[0].b, wall: false } : null;
    };
    const p = side(-1);
    const q = side(1);
    if (!p || !q || (p.wall && q.wall)) continue;
    const D = q.c - p.c;
    const a = Math.max(p.a, q.a);
    const b = Math.min(p.b, q.b);
    if (D < 480 || D > 1300 || b - a < 1100) continue;
    found.push({ vertical, c0: p.c, c1: q.c, a, b, wall0: w0 - (lo - p.c), wall1: w1 - (q.c - hi), L: (b - a) / D });
  }
  found.sort((p, q) => q.L - p.L);
  return found[0] ?? null;
}

export interface KitchenRead {
  room: Room;
  frame: Frame;
  stove: Stove | null;
  stoveStrip: Strip | null;
  sink: { minX: number; minY: number; maxX: number; maxY: number; score: number } | null;
  sinkStrip: Strip | null;
}
/** コンロ・流しと、その載る台 */
export function readKitchenParts(room: Room, segs: ShapeSeg[], arcs: ShapeArc[]): KitchenRead[] {
  const out: KitchenRead[] = [];
  const stove = findStoves(room, segs, arcs).sort((p, q) => q.n - p.n)[0] ?? null;
  // 部屋の向きに加えて、部屋の中の長い線の向き（斜めに置いた島）でも見る
  const degs = roomAngles(room);
  for (const d of lineAngles(linesInRoom(room, segs, [], frameOf(0), 45))) if (!degs.some((o) => Math.abs(o - d) < 2 || Math.abs(o - d) > 88)) degs.push(d);
  for (const deg of degs) {
    const f = frameOf(deg);
    const poly = room.polygon.map(f.to);
    const ls = linesInRoom(room, segs, arcs, f, 45).filter((s) => !s.dashed);
    const ax = mergeAxisLines(ls, 30, 30);
    const at = stove ? f.to(stove.c) : null;
    const stoveStrip = at ? stripAround(ax, poly, { minX: at.x - 120, maxX: at.x + 120, minY: at.y - 120, maxY: at.y + 120 }, true) : null;
    const chains = chainsOf(ls);
    const shapes = chains.map(shapeOf);
    let best: (KitchenRead['sink'] & { strip: Strip }) | null = null;
    for (const s of shapes) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      const L = Math.max(w, h);
      const S = Math.min(w, h);
      if (L < 380 || L > 980 || S < 270 || S > 620 || s.ring < 0.75 || s.curve > 0.6) continue;
      if (at && at.x > s.minX - 60 && at.x < s.maxX + 60 && at.y > s.minY - 60 && at.y < s.maxY + 60) continue;
      const strip = stripAround(ax, poly, s);
      if (!strip) continue;
      const inner = shapes.filter((q) => q.segs !== s.segs && q.minX > s.minX - 60 && q.maxX < s.maxX + 60 && q.minY > s.minY - 60 && q.maxY < s.maxY + 60).length;
      const longways = strip.vertical ? h >= w * 0.95 : w >= h * 0.95;
      const same = stoveStrip && stoveStrip.vertical === strip.vertical && Math.abs(stoveStrip.c0 - strip.c0) < 60;
      const far = at ? Math.hypot((s.minX + s.maxX) / 2 - at.x, (s.minY + s.maxY) / 2 - at.y) : 0;
      const score = (longways ? 1 : 0) + (inner >= 1 && inner <= 14 ? 1 : 0) + (s.curve > 0.03 ? 0.6 : 0) + (s.ring > 0.9 ? 0.4 : 0) + (same ? 1 : 0) + (at ? (far < 3200 ? 0.5 : -2) : 0) + band(L, 560, 850, 200);
      if (!best || score > best.score) best = { minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY, score, strip };
    }
    if (stoveStrip || best) out.push({ room, frame: f, stove, stoveStrip, sink: best, sinkStrip: best?.strip ?? null });
  }
  return out;
}

/**
 * 画像の図面で室名の読めなかった小部屋の用途を、中の設備の形から推定する（便器 → トイレ、浴槽 → 浴室）。
 * 名前の点（−1）を含めた点数なので、形だけで満点に近い物だけが残る
 */
export function guessWetRoom(room: Room, segs: ShapeSeg[], arcs: ShapeArc[]): 'toilet' | 'bath' | null {
  const area = room.area;
  const wc = area >= 0.9 && area <= 3.4 ? (scoreToilets(room, segs, arcs, true).find((h) => h.along <= 560)?.score ?? 0) : 0;
  const bath = area >= 1.8 && area <= 5 ? (scoreBaths(room, segs, arcs, true)[0]?.score ?? 0) : 0;
  if (Math.max(wc, bath) < 4.4) return null;
  // 浴槽の片側だけの丸みも便器の形に見えるので、浴室の広さがあれば浴槽を先に見る
  return bath >= 4.4 || bath > wc ? 'bath' : 'toilet';
}
