/**
 * 開けた折れ戸（くの字）を、破線で描く図面。
 *
 * 他社の CAD・作図ソフトでは、閉じた折れ戸を壁の線の上に、開けた形を破線のくの字で描く。破線は「そこに無いもの」なので
 * 折れ戸の記号として見ておらず、収納の前が「壁の無い所」か引戸になっていた。破線には 2 通りある:
 *  - 1 本の線に破線の指定が付いたもの
 *  - 短い線（20〜80mm）を並べたもの。ここで 1 本につなぎ直す
 * 板を厚みのある細い四角で描く図面では、くの字の角度は 7° ほどまで小さくなる（2 枚の板の内側の辺）。
 *
 * 窓の開きの三角・洋服掛けの点線とも形が似るので、くの字だけでは戸にしない（使う側で、間口と板の幅の合計が合うことを見る）。
 * 切り替え: globalThis.__NO_DASHED_FOLD
 */
import type { Vec2 } from '../core/types';
import type { Chevron } from './doorLeaves';
import type { Seg } from './walls';

type L2 = { a: Vec2; b: Vec2 };
const lenOf = (s: L2) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
const MIN = 180;
const MAX = 700;
/** 縦横の線（壁・棚・通り芯の点線）は見ない: 傾き 1.2° 以上 */
const slanted = (s: L2) => Math.min(Math.abs(s.b.x - s.a.x), Math.abs(s.b.y - s.a.y)) >= lenOf(s) * 0.021;

/** 短い線が一直線に並んだ点線を、1 本の線につなぐ（長さ 180〜700mm になるもの） */
export function joinDashes(segs: readonly Seg[]): L2[] {
  const ds = segs.filter((s) => s.source === 'stroke' && !s.dashed && lenOf(s) >= 18 && lenOf(s) <= 85 && slanted(s)).map((s) => (s.a.x <= s.b.x ? { a: s.a, b: s.b } : { a: s.b, b: s.a }));
  // ハッチ・植栽の細かい線だけで何万本にもなる図面は、点線として追わない
  if (ds.length < 8 || ds.length > 60000) return [];
  const CELL = 100;
  const hash = new Map<string, number[]>();
  const at = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  ds.forEach((s, i) => {
    const k = at(s.a.x, s.a.y);
    const v = hash.get(k);
    if (v) v.push(i);
    else hash.set(k, [i]);
  });
  /** i の次に続く断片（すき間 8〜80mm・同じ向き・同じくらいの長さ） */
  const nextOf = (i: number): number => {
    const s = ds[i];
    const l = lenOf(s);
    const u = { x: (s.b.x - s.a.x) / l, y: (s.b.y - s.a.y) / l };
    let best = -1;
    let gap = 80;
    const cx = Math.floor(s.b.x / CELL);
    const cy = Math.floor(s.b.y / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++)
      for (let gy = cy - 1; gy <= cy + 1; gy++)
        for (const j of hash.get(`${gx},${gy}`) ?? []) {
          if (j === i) continue;
          const q = ds[j];
          const t = (q.a.x - s.b.x) * u.x + (q.a.y - s.b.y) * u.y;
          if (t < 8 || t >= gap) continue;
          const m = lenOf(q);
          if (m > l * 1.8 || l > m * 1.8) continue;
          const off = (p: Vec2) => Math.abs((p.x - s.b.x) * -u.y + (p.y - s.b.y) * u.x);
          // 座標が粗く丸められた図面では、断片 1 本の向きが 8° ほどぶれる
          if (off(q.a) > 4 + t * 0.14 || off(q.b) > 4 + (t + m) * 0.14) continue;
          best = j;
          gap = t;
        }
    return best;
  };
  const next = ds.map((_, i) => nextOf(i));
  const hasPrev = new Uint8Array(ds.length);
  next.forEach((j) => { if (j >= 0) hasPrev[j] = 1; });
  const out: L2[] = [];
  for (let i = 0; i < ds.length; i++) {
    if (hasPrev[i] || next[i] < 0) continue;
    const chain = [i];
    for (let j = next[i]; j >= 0 && chain.length < 40 && !chain.includes(j); j = next[j]) chain.push(j);
    const line = { a: ds[i].a, b: ds[chain[chain.length - 1]].b };
    const L = lenOf(line);
    if (chain.length < 4 || L < MIN || L > MAX || !slanted(line)) continue;
    const u = { x: (line.b.x - line.a.x) / L, y: (line.b.y - line.a.y) / L };
    const drawn = chain.reduce((n, j) => n + lenOf(ds[j]), 0);
    if (drawn < L * 0.35 || !chain.every((j) => Math.abs((ds[j].a.x - line.a.x) * -u.y + (ds[j].a.y - line.a.y) * u.x) <= 8)) continue;
    out.push(line);
  }
  return out;
}

const memo = new WeakMap<readonly Seg[], Chevron[]>();

/** 破線のくの字: 同じ長さの破線 2 本が、端をほぼ共有し（12mm まで）、縦か横の線について左右対称に開く */
export function dashedChevrons(segs: readonly Seg[]): Chevron[] {
  if ((globalThis as { __NO_DASHED_FOLD?: boolean }).__NO_DASHED_FOLD) return [];
  const had = memo.get(segs);
  if (had) return had;
  const drawn = segs.filter((s) => s.dashed && s.source === 'stroke' && lenOf(s) >= MIN && lenOf(s) <= MAX && slanted(s));
  const legs: L2[] = [...drawn, ...joinDashes(segs)];
  const out: Chevron[] = [];
  for (let i = 0; i < legs.length; i++)
    for (let j = i + 1; j < legs.length; j++) {
      const [p, q] = [legs[i], legs[j]];
      const [lp, lq] = [lenOf(p), lenOf(q)];
      // つなぎ直した点線は、壁の線に重なる足もとの断片が 1 本欠けていることがある
      if (Math.abs(lp - lq) > Math.max(Math.max(lp, lq) * 0.12, i >= drawn.length ? 80 : 0)) continue;
      const leg = Math.max(lp, lq);
      for (const [a, f0] of [[p.a, p.b], [p.b, p.a]])
        for (const [b, f1] of [[q.a, q.b], [q.b, q.a]]) {
          if (Math.hypot(a.x - b.x, a.y - b.y) > 12) continue;
          const [u, w] = [{ x: (f0.x - a.x) / lp, y: (f0.y - a.y) / lp }, { x: (f1.x - b.x) / lq, y: (f1.y - b.y) / lq }];
          const ang = (Math.acos(Math.max(-1, Math.min(1, u.x * w.x + u.y * w.y))) * 180) / Math.PI;
          if (ang < 5 || ang > 66) continue;
          // 開く向き（2 本の間）が縦か横
          const m = { x: u.x + w.x, y: u.y + w.y };
          if (Math.min(Math.abs(m.x), Math.abs(m.y)) > Math.max(Math.abs(m.x), Math.abs(m.y)) * 0.06) continue;
          out.push({ apex: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, f0: { x: a.x + u.x * leg, y: a.y + u.y * leg }, f1: { x: b.x + w.x * leg, y: b.y + w.y * leg }, leg });
        }
    }
  memo.set(segs, out);
  return out;
}
