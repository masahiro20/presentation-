/**
 * 段の番号（1・2・3…）から階段を読む。
 *
 * 平面詳細図・設備図では、踏面 1 枚ごとに番号を振ることが多い。番号は 1 ずつ増え、踏面の間隔（18〜33cm）でまっすぐ並ぶので、
 * 線の描き方（切断線・回り段・手すり・色）が図面ごとに違っても、昇る向き・曲がる向き・列の数がそのまま分かる。
 *  - 列 = 4 つ以上（曲がった先の列は 2 つ以上）続けて同じ間隔でまっすぐ並ぶ番号
 *  - 1 列 = 直階段、直角に 2 列 = かね折れ、向かい合う 2 列 = 折り返し
 *  - 幅は、番号の両脇の壁。壁が近くに無ければ、番号をまたぐ段の線の長さ
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import { parseStairMark } from './labels';
import type { Seg } from './walls';

type Side = Stair['entry'];
export interface NumberedStair {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  kind: 'straight' | 'u' | 'uOpen' | 'l';
  /** 番号の小さいほうの口（昇り口）と、そこから昇るときに曲がる向き */
  entry: Side;
  turn?: 'left' | 'right';
  /** 番号の大きいほうの口（上の階で降り始める所） */
  topEntry: Side;
  flightWidth: number;
  midRun?: number;
  pitch: number;
  /** 最初の列の両端（座標の小さい側・大きい側）で、端の番号の外側に段の線があったか */
  drawn: { lo: boolean; hi: boolean };
  /** 最初の列に、番号をまたぐ段の線が 3 本以上あったか（幅の根拠） */
  lined: boolean;
  count: number;
  first: Vec2 & { n: number };
  last: Vec2 & { n: number };
}

interface Num extends Vec2 {
  n: number;
}
interface Run {
  from: number;
  to: number;
  dir: Vec2;
}
const MIN_PITCH = 180;
const MAX_PITCH = 330;

/** 同じ位置の線の切れ端を、番号の文字のすき間（300 以内。番号の並び c を含むか、すき間が 60 以内）で 1 本につなぐ。段の線は番号の所で切って描かれることがある */
function joinBroken(list: { at: number; c0: number; c1: number }[], c: number): { at: number; c0: number; c1: number }[] {
  const out: { at: number; c0: number; c1: number }[] = [];
  for (const t of [...list].sort((p, q) => p.at - q.at || p.c0 - q.c0)) {
    const m = out.find((o) => Math.abs(o.at - t.at) <= 8 && t.c0 - o.c1 <= 300 && o.c0 - t.c1 <= 300 && (Math.max(t.c0 - o.c1, o.c0 - t.c1) <= 60 || (Math.min(o.c1, t.c1) < c + 60 && Math.max(o.c0, t.c0) > c - 60)));
    if (m) {
      m.c0 = Math.min(m.c0, t.c0);
      m.c1 = Math.max(m.c1, t.c1);
    } else out.push({ ...t });
  }
  return out;
}

const axisOf = (a: Vec2, b: Vec2): { dir: Vec2; d: number } | null => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.max(Math.abs(dx), Math.abs(dy));
  if (Math.min(Math.abs(dx), Math.abs(dy)) > 60) return null;
  return { dir: Math.abs(dx) > Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) }, d };
};
/** 向きの先の辺 */
const sideOf = (d: Vec2): Side => (d.x > 0 ? 'e' : d.x < 0 ? 'w' : d.y > 0 ? 's' : 'n');

/** 番号のつながりを、まっすぐ等間隔に並ぶ列に分ける */
function runsOf(chain: Num[]): Run[] {
  const out: Run[] = [];
  let i = 0;
  while (i + 1 < chain.length) {
    const st = axisOf(chain[i], chain[i + 1]);
    if (!st || st.d < MIN_PITCH || st.d > MAX_PITCH) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j + 1 < chain.length) {
      const nx = axisOf(chain[j], chain[j + 1]);
      if (!nx || nx.dir.x !== st.dir.x || nx.dir.y !== st.dir.y || Math.abs(nx.d - st.d) > 45) break;
      j++;
    }
    // 角を曲がった先の列は、切断線で 2 つしか番号が無いことがある（最初の列と同じ間隔なら列とみなす）
    const pitch0 = out.length ? axisOf(chain[out[0].from], chain[out[0].from + 1])!.d : 0;
    if (j - i + 1 >= 3 || (out.length && Math.abs(st.d - pitch0) <= 30)) out.push({ from: i, to: j, dir: st.dir });
    i = j;
  }
  return out;
}

function numbersOf(texts: { str: string; x: number; y: number }[]): Num[] {
  const all: Num[] = texts
    .map((t) => ({ s: t.str.normalize('NFKC').trim(), x: t.x, y: t.y }))
    .filter((t) => /^\d{1,2}$/.test(t.s) && +t.s >= 1 && +t.s <= 20)
    .map((t) => ({ n: +t.s, x: t.x, y: t.y }));
  // 縁取りのために同じ文字を少しずつずらして何度も重ねた図がある。1 つにまとめる
  const nums: Num[] = [];
  const add = (a: Num) => { if (!nums.some((b) => b.n === a.n && Math.hypot(a.x - b.x, a.y - b.y) <= 60)) nums.push(a); };
  all.forEach(add);
  // 隣り合う 2 つの番号が 1 つの文字列（「14 13」）になっている図: 続きの番号までの間を踏面 1.5 枚ぶんとして、2 つに分ける。
  // 切り替え: globalThis.__NO_NUMBER_PAIR
  if (!(globalThis as { __NO_NUMBER_PAIR?: boolean }).__NO_NUMBER_PAIR)
    for (const t of texts) {
      const m = /^(\d{1,2})\s+(\d{1,2})$/.exec(t.str.normalize('NFKC').trim());
      if (!m || Math.abs(+m[1] - +m[2]) !== 1 || Math.max(+m[1], +m[2]) > 20 || Math.min(+m[1], +m[2]) < 1) continue;
      const step = +m[2] - +m[1]; // 右へ 1 つ進むと増える番号
      const p = [1, -1].map((side) => {
        const q = all.find((a) => a.n === (side > 0 ? +m[2] + step : +m[1] - step) && Math.abs(a.y - t.y) <= 60 && (a.x - t.x) * side >= MIN_PITCH * 1.5 && (a.x - t.x) * side <= MAX_PITCH * 1.5);
        return q ? Math.abs(q.x - t.x) / 1.5 : 0;
      }).find((d) => d > 0);
      if (!p) continue;
      add({ n: +m[1], x: t.x - p / 2, y: t.y });
      add({ n: +m[2], x: t.x + p / 2, y: t.y });
    }
  return nums;
}

/**
 * 上下の階の図に、同じ段の番号が同じ並びで描かれているとき（上の階の図にも昇り始めから番号を振る描き方）、
 * 番号が重なる動かし方。1 段目は 1 か所しか無いので、壁の重なりより確かな位置合わせの手がかりになる。
 * 3 つ以上の番号がそろって同じだけずれている組が 1 つに決まるときだけ返す（切り替え: globalThis.__NO_ALIGN_NUMBERS）
 */
export function stepNumberShift(lower: { str: string; x: number; y: number }[], upper: { str: string; x: number; y: number }[], climbsOn = false): Vec2 | null {
  if ((globalThis as { __NO_ALIGN_NUMBERS?: boolean }).__NO_ALIGN_NUMBERS) return null;
  const chainOf = (t: typeof lower) => {
    const nums = numbersOf(t);
    // 段の番号（すぐ前か後の番号が、踏面の間隔でまっすぐ隣にある）だけ
    return nums.filter((a) => nums.some((b) => { const q = Math.abs(a.n - b.n) === 1 ? axisOf(a, b) : null; return q && q.d >= MIN_PITCH && q.d <= MAX_PITCH; }));
  };
  const A = chainOf(lower);
  const B = chainOf(upper);
  // 上の階からさらに昇る階段があり、その 1 段目のそばに UP があるなら、上の階の番号は「上の階から昇る階段」の番号（下の階の 1 段目とは別の段）。
  // 同じ階段室に重ねた折り返しどうしは番号の並びも似ていて、1 段ずれた所で全部の番号が重なり、階ごと踏面 1 枚ぶんずれていた。
  // 元の動きに戻す切り替え: globalThis.__NO_ALIGN_NUMBERS_OWN
  if (climbsOn && !(globalThis as { __NO_ALIGN_NUMBERS_OWN?: boolean }).__NO_ALIGN_NUMBERS_OWN && B.some((b) => b.n === 1 && upper.some((t) => parseStairMark(t.str) === 'up' && Math.hypot(t.x - b.x, t.y - b.y) <= 900))) return null;
  let best: { d: Vec2; hits: number } | null = null;
  let second = 0;
  for (const a of A)
    for (const b of B) {
      if (a.n !== b.n) continue;
      const d = { x: a.x - b.x, y: a.y - b.y };
      const hits = new Set(A.filter((p) => B.some((q) => q.n === p.n && Math.hypot(q.x + d.x - p.x, q.y + d.y - p.y) <= 40)).map((p) => p.n)).size;
      if (best && Math.hypot(best.d.x - d.x, best.d.y - d.y) <= 80) continue;
      if (!best || hits > best.hits) {
        second = best?.hits ?? 0;
        best = { d, hits };
      } else second = Math.max(second, hits);
    }
  // 上の階の図の番号は、降り口から数えてあることもある（別の並び）。両方の図にある番号の 4 分の 3 以上がそろうときだけ
  const common = new Set(A.filter((p) => B.some((q) => q.n === p.n)).map((p) => p.n)).size;
  return best && best.hits >= 3 && best.hits > second && best.hits >= common * 0.75 ? best.d : null;
}

export function readNumberedStairs(texts: { str: string; x: number; y: number }[], segs: Seg[], isWall: (p: Vec2) => boolean): NumberedStair[] {
  if ((globalThis as { __NO_STEP_NUMBERS?: boolean }).__NO_STEP_NUMBERS) return [];
  const nums = numbersOf(texts);
  if (nums.length < 3) return [];
  // 元の動き（番号の並びを段の真ん中とみなす）に戻す切り替え: globalThis.__NO_NUMBER_AT_EDGE
  const noEdge = !!(globalThis as { __NO_NUMBER_AT_EDGE?: boolean }).__NO_NUMBER_AT_EDGE;
  const chains: Num[][] = nums.map((a) => {
    const ch = [a];
    for (;;) {
      const last = ch[ch.length - 1];
      const find = (n: number, reach: number) =>
        nums
          .filter((b) => b.n === n)
          .map((b) => ({ b, d: Math.hypot(b.x - last.x, b.y - last.y) }))
          .filter((q) => q.d >= 120 && q.d <= reach)
          .sort((p, q) => p.d - q.d)[0];
      // 角の番号は、ほかの注記とくっついて読めないことがある: 3 つ以上並んだ後なら 1 つ飛ばしてもよい
      const next = find(last.n + 1, 1200) ?? (ch.length >= 3 ? find(last.n + 2, 1700) : undefined);
      if (!next) return ch;
      ch.push(next.b);
    }
  });
  chains.sort((a, b) => b.length - a.length);
  const used = new Set<Num>();
  const out: NumberedStair[] = [];
  for (const chain0 of chains) {
    if (chain0.length < 3 || chain0.some((q) => used.has(q))) continue;
    let runs = runsOf(chain0);
    // 4 つ以上並ぶ列があること。切断線のすぐ手前までの階段は 1・2・3 の 3 つでも、そばに UP の文字があれば階段とする
    const foot = chain0[0].n === 1 && texts.some((t) => parseStairMark(t.str) === 'up' && Math.hypot(t.x - chain0[0].x, t.y - chain0[0].y) <= 900);
    if (!runs.some((r) => r.to - r.from >= 3 || (foot && r.from === 0))) continue;
    runs = runs.slice(0, 3);
    // 列の外の番号は、列と列の間の角（回り段・踊り場）と、列の端から 3 つまでだけを階段に入れる
    const chain = chain0.slice(Math.max(0, runs[0].from - 3), runs[runs.length - 1].to + 4);
    const shift = Math.max(0, runs[0].from - 3);
    runs = runs.map((r) => ({ ...r, from: r.from - shift, to: r.to - shift }));
    chain.forEach((q) => used.add(q));
    const pitches: number[] = [];
    const boxes = runs.map((r) => {
      const v = r.dir.x === 0;
      const along = (p: Vec2) => (v ? p.y : p.x);
      const cross = (p: Vec2) => (v ? p.x : p.y);
      const pts = chain.slice(r.from, r.to + 1);
      const pitch = Math.abs(along(pts[pts.length - 1]) - along(pts[0])) / (pts.length - 1);
      pitches.push(pitch);
      const c = pts.map(cross).sort((a, b) => a - b)[pts.length >> 1];
      const lo = Math.min(...pts.map(along));
      const hi = Math.max(...pts.map(along));
      // 番号をまたぐ段の線
      const cut = (min: number, dashed: boolean) =>
        segs
          .filter((s) => (dashed || !s.dashed) && Math.abs(along(s.a) - along(s.b)) < 12 && Math.abs(cross(s.a) - cross(s.b)) >= min && Math.abs(cross(s.a) - cross(s.b)) <= 1900)
          .map((s) => ({ at: (along(s.a) + along(s.b)) / 2, c0: Math.min(cross(s.a), cross(s.b)), c1: Math.max(cross(s.a), cross(s.b)) }))
          .filter((s) => s.at > lo - pitch * 1.1 && s.at < hi + pitch * 1.1);
      const over = (l: { at: number; c0: number; c1: number }[]) => l.filter((s) => s.c0 < c + 60 && s.c1 > c - 60);
      let treads = over(cut(450, true));
      // 段の線が番号の所で切れている図: 切れ端をつないだ線が 3 本以上あれば、それを段の線とする
      if (!noEdge && treads.length < 3) {
        const joined = over(joinBroken(cut(40, false), c)).filter((t) => t.c1 - t.c0 >= 600 && t.c1 - t.c0 <= 1300);
        if (joined.length >= 3) treads = joined;
      }
      const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
      const enough = treads.length >= 3;
      let wallHit = { lo: false, hi: false };
      const edge = (sign: 1 | -1): number => {
        const hits: number[] = [];
        for (const p of pts) {
          for (let d = 100; d <= 1000; d += 20) {
            const q = v ? { x: c + sign * d, y: along(p) } : { x: along(p), y: c + sign * d };
            if (isWall(q)) {
              hits.push(d);
              break;
            }
          }
        }
        if (hits.length >= pts.length * 0.6) {
          wallHit = sign > 0 ? { ...wallHit, hi: true } : { ...wallHit, lo: true };
          return c + sign * med(hits);
        }
        return enough ? (sign > 0 ? med(treads.map((t) => t.c1)) : med(treads.map((t) => t.c0))) : c + sign * 455;
      };
      let c0 = edge(-1);
      let c1 = edge(1);
      // 直階段 1 本の幅は 60〜120cm。壁が遠い（ホールの脇の階段）ときは、段の線の長さで決める
      if (c1 - c0 > 1200 && enough) {
        c0 = Math.max(c0, med(treads.map((t) => t.c0)));
        c1 = Math.min(c1, med(treads.map((t) => t.c1)));
      }
      if (!noEdge && !enough && wallHit.lo !== wallHit.hi && c1 - c0 < 800) {
        // 段の線が無く、片側だけ壁: 番号が壁に寄っていても、段の幅は壁から半間
        if (wallHit.lo) c1 = c0 + 910;
        else c0 = c1 - 910;
      }
      if (c1 - c0 > 1300) {
        c0 = Math.max(c0, c - 455);
        c1 = Math.min(c1, c + 455);
      }
      if (!noEdge && enough) {
        // 番号は段の真ん中とは限らない（段の端のほうに縦に並べる図がある）。番号から決めた幅が、段の線より狭ければ、段の線の端から（壁があれば壁まで）
        const [t0, t1] = [med(treads.map((t) => t.c0)), med(treads.map((t) => t.c1))];
        if (t1 - t0 >= 600 && (t1 - t0 <= 1300 || runs.length === 1) && t1 - t0 > c1 - c0 + 100) {
          c0 = Math.min(c0, t0);
          c1 = Math.max(c1, t1);
        }
      }
      // 列の端は、最初・最後の番号の外側の段の線（無ければ間隔の半分）
      // 昇り切った番号は、上の階の床（最後の段の線の外）に書かれることがある: その番号の外に線が無ければ、内側の線までを階段とする
      const top = r.to === chain.length - 1 ? along(chain[r.to]) : null;
      const outer = (at: number, sign: 1 | -1) => {
        const l = treads.map((t) => (t.at - at) * sign).filter((d) => d > 20 && d < pitch * 0.95);
        if (l.length) return at + sign * Math.min(...l);
        const back = at === top ? treads.map((t) => (at - t.at) * sign).filter((d) => d > 20 && d < pitch * 0.95) : [];
        return back.length ? at - sign * Math.min(...back) : at + sign * (pitch / 2);
      };
      const a0 = outer(lo, -1);
      const a1 = outer(hi, 1);
      // 端の番号の外側に、段の線があるか（無い端は、間隔の半分で決めただけ）
      const line = (at: number, sign: 1 | -1) => treads.some((t) => (t.at - at) * sign > 20 && (t.at - at) * sign < pitch * 0.95);
      return { lined: enough, drawn: { lo: line(lo, -1), hi: line(hi, 1) }, v, w: c1 - c0, minX: v ? c0 : a0, maxX: v ? c1 : a1, minY: v ? a0 : c0, maxY: v ? a1 : c1 };
    });
    const box = {
      minX: Math.min(...boxes.map((b) => b.minX)),
      minY: Math.min(...boxes.map((b) => b.minY)),
      maxX: Math.max(...boxes.map((b) => b.maxX)),
      maxY: Math.max(...boxes.map((b) => b.maxY)),
    };
    const a = runs[0];
    const z = runs[runs.length - 1];
    const dot = a.dir.x * z.dir.x + a.dir.y * z.dir.y;
    let kind: NumberedStair['kind'] = 'straight';
    if (runs.length > 1 && dot === 0) kind = 'l';
    else if (runs.length > 1 && dot < 0) kind = 'u';
    else if (runs.length > 1) continue; // 同じ向きに 2 列 = 途中が読めていない
    // 角（列と列の間の番号）まで含め、その先の壁までを階段にする
    if (kind !== 'straight') {
      for (const q of chain.slice(a.to + 1, z.from)) {
        box.minX = Math.min(box.minX, q.x - 100);
        box.maxX = Math.max(box.maxX, q.x + 100);
        box.minY = Math.min(box.minY, q.y - 100);
        box.maxY = Math.max(box.maxY, q.y + 100);
      }
      // 角の番号が読めていれば壁まで 70cm、読めていなければ列の幅 1 つぶん先まで
      const reach = z.from - a.to > 1 ? 700 : boxes[0].w + 200;
      const grow = (sd: Side) => {
        const h = sd === 'e' || sd === 'w';
        const sign = sd === 'e' || sd === 's' ? 1 : -1;
        const e = sd === 'e' ? box.maxX : sd === 'w' ? box.minX : sd === 's' ? box.maxY : box.minY;
        const ds: number[] = [];
        for (const f of [0.2, 0.5, 0.8]) {
          for (let d = 0; d <= reach; d += 20) {
            const o = h ? box.minY + (box.maxY - box.minY) * f : box.minX + (box.maxX - box.minX) * f;
            if (isWall(h ? { x: e + sign * d, y: o } : { x: o, y: e + sign * d })) {
              ds.push(d);
              break;
            }
          }
        }
        if (ds.length < 2) return;
        const d = ds.sort((p, q) => p - q)[ds.length >> 1];
        if (sd === 'e') box.maxX += d;
        else if (sd === 'w') box.minX -= d;
        else if (sd === 's') box.maxY += d;
        else box.minY -= d;
      };
      grow(sideOf(a.dir));
      if (kind === 'l') grow(sideOf({ x: -z.dir.x, y: -z.dir.y }));
    }
    if (box.maxX - box.minX > 4600 || box.maxY - box.minY > 4600) continue;
    const mid = (r: Run): Vec2 => ({ x: (chain[r.from].x + chain[r.to].x) / 2, y: (chain[r.from].y + chain[r.to].y) / 2 });
    const v2 = { x: mid(z).x - mid(a).x, y: mid(z).y - mid(a).y };
    const turn = kind === 'straight' ? undefined : a.dir.x * v2.y - a.dir.y * v2.x > 0 ? ('right' as const) : ('left' as const);
    const w = boxes[0].w;
    let midRun: number | undefined;
    if (kind === 'u') {
      const acr = boxes[0].v ? box.maxX - box.minX : box.maxY - box.minY;
      if (acr - boxes[0].w - boxes[boxes.length - 1].w >= 500) {
        kind = 'uOpen';
        midRun = Math.round(acr - boxes[0].w - boxes[boxes.length - 1].w);
      }
    }
    out.push({
      ...box,
      kind,
      entry: sideOf({ x: -a.dir.x, y: -a.dir.y }),
      topEntry: sideOf(z.dir),
      ...(turn ? { turn } : {}),
      flightWidth: Math.round(w),
      ...(midRun ? { midRun } : {}),
      pitch: Math.round(pitches[0] * 10) / 10,
      drawn: boxes[0].drawn,
      lined: boxes[0].lined,
      count: chain.length,
      first: chain[0],
      last: chain[chain.length - 1],
    });
  }
  return out;
}

/**
 * 線の読み s が、番号の読み q より、昇る向きに段 1〜2 枚ぶん短いとき（最初・最後の段の線が、床の線や壁の線に重なって落ちた）: 番号のある段まで伸ばす。
 * 元の動きに戻す切り替え: globalThis.__NO_NUMBER_REACH
 */
function reachNumbered(s: Stair, q: NumberedStair, level: number): void {
  if ((globalThis as { __NO_NUMBER_REACH?: boolean }).__NO_NUMBER_REACH || s.tilt) return;
  const straight = s.kind === 'straight' && q.kind === 'straight';
  if (!straight && !(q.kind === s.kind && s.kind === 'u' && s.entry === q.entry)) return;
  const h = q.entry === 'w' || q.entry === 'e';
  if ((s.entry === 'w' || s.entry === 'e') !== h) return;
  const keys = h ? (['minX', 'maxX'] as const) : (['minY', 'maxY'] as const);
  for (const k of keys) {
    // 折り返しは、口の側の端だけ（奥は踊り場で、番号の並びの外）
    if (!straight && k !== (q.entry === 'w' ? 'minX' : q.entry === 'e' ? 'maxX' : q.entry === 'n' ? 'minY' : 'maxY')) continue;
    const d = k.startsWith('min') ? s[k] - q[k] : q[k] - s[k];
    if (!q.drawn[k.startsWith('min') ? 'lo' : 'hi'] || d < q.pitch * 0.6 || d > q.pitch * 2.3) continue;
    s[k] = q[k];
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 段の番号のある段まで伸ばした: ${k} ${Math.round(d)}`);
  }
}

/**
 * 線から読んだ直階段の幅が、番号をまたぐ段の線よりはっきり広いとき（隣のホールの通り芯・目地まで段の線に入れた）: 幅だけ番号の読みにする。
 * 切り替え: globalThis.__NO_NUMBER_LANE
 */
function narrowNumbered(stairs: Stair[], q: NumberedStair, level: number): void {
  if ((globalThis as { __NO_NUMBER_LANE?: boolean }).__NO_NUMBER_LANE || q.kind !== 'straight' || !q.lined) return;
  const h = q.entry === 'w' || q.entry === 'e';
  const [c0, c1, a0, a1] = h ? (['minY', 'maxY', 'minX', 'maxX'] as const) : (['minX', 'maxX', 'minY', 'maxY'] as const);
  const w = q[c1] - q[c0];
  if (w < 600) return;
  for (const s of stairs) {
    if (s.kind !== 'straight' || s.tilt || (s.entry === 'w' || s.entry === 'e') !== h) continue;
    if (s[c1] - s[c0] < w * 1.4 || s[c0] > q[c0] + 60 || s[c1] < q[c1] - 60) continue;
    if (Math.min(s[a1], q[a1]) - Math.max(s[a0], q[a0]) < Math.min(s[a1] - s[a0], q[a1] - q[a0]) * 0.8) continue;
    (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${level}F 段の番号のある列の幅に合わせた: ${Math.round(s[c1] - s[c0])} → ${Math.round(w)}`);
    s[c0] = q[c0];
    s[c1] = q[c1];
  }
}

const numbered = new WeakMap<Stair, NumberedStair>();

/**
 * 番号から読んだ階段を、線から読んだ階段と突き合わせる: ほぼ同じ範囲（重なり 6 割以上）なら線の読みのまま。
 * 範囲が違う・読めていない所は番号の読みにする。goesUp は、線の読み → UP／DN の文字 → 階の順で決める。
 */
export function mergeNumberedStairs(stairs: Stair[], found: NumberedStair[], level: number, marks: { up: Vec2[]; down: Vec2[] }, inside: (p: Vec2) => boolean): Stair[] {
  const added: Stair[] = [];
  for (const q of found) {
    const c = { x: (q.minX + q.maxX) / 2, y: (q.minY + q.maxY) / 2 };
    if (!inside(c)) continue;
    narrowNumbered(stairs, q, level);
    const areaQ = (q.maxX - q.minX) * (q.maxY - q.minY);
    const inter = (s: Stair) => Math.max(0, Math.min(s.maxX, q.maxX) - Math.max(s.minX, q.minX)) * Math.max(0, Math.min(s.maxY, q.maxY) - Math.max(s.minY, q.minY));
    const area = (s: Stair) => (s.maxX - s.minX) * (s.maxY - s.minY);
    const over = stairs.filter((s) => inter(s) > Math.min(area(s), areaQ) * 0.3);
    const same = over.find((s) => inter(s) / (area(s) + areaQ - inter(s)) >= 0.6);
    if (same) {
      reachNumbered(same, q, level);
      continue;
    }
    // 線の読みのほうが大きく、番号の範囲をほぼ含むとき（番号は切断線まで）は、線の読みを残す
    if (over.some((s) => area(s) > areaQ && inter(s) >= areaQ * 0.85)) continue;
    const near = (l: Vec2[], p: Vec2) => l.some((t) => Math.hypot(t.x - p.x, t.y - p.y) <= 900);
    // 降り口から数えた番号（1 のそばに DN）は、上から下への並び
    const fromTop = near(marks.down, q.first) && !near(marks.down, q.last) && !near(marks.up, q.first);
    const goesUp = fromTop ? false : near(marks.up, q.first) ? true : near(marks.down, q.last) ? false : over[0] ? over[0].goesUp : level === 1;
    for (const s of over) stairs.splice(stairs.indexOf(s), 1);
    const flip = (t: 'left' | 'right') => (t === 'left' ? 'right' : 'left');
    const st: Stair = {
      id: `F${level}-S${stairs.length + 1}`,
      minX: q.minX,
      minY: q.minY,
      maxX: q.maxX,
      maxY: q.maxY,
      kind: q.kind,
      // 降りる階段は、降り口から見た向き（assemble の線の読みと同じ）。折り返しは昇り口・降り口が同じ辺で、回る向きは昇る人から見る
      entry: fromTop || goesUp || q.kind === 'u' || q.kind === 'uOpen' ? q.entry : q.topEntry,
      ...(q.turn ? { turn: (fromTop ? q.kind === 'l' : goesUp || q.kind !== 'l') ? q.turn : flip(q.turn) } : {}),
      goesUp,
      treadPitch: q.pitch,
      ...(q.kind === 'l' ? { flightWidth: q.flightWidth } : {}),
      ...(q.midRun ? { midRun: q.midRun } : {}),
    };
    if (!fromTop) numbered.set(st, q);
    stairs.push(st);
    added.push(st);
  }
  return added;
}

/**
 * 上の階の図には、昇り始め（1〜3 段目）から番号が振ってあり、かね折れ・折り返しの全部が描かれているのに、
 * 下の階の図は切断線までの短い直階段のとき: 下の階も、上の階の図の形で昇る（短いままだと上の階に着かない）
 */
export function finishByNumbers(floors: Floor[], warnings?: string[]): number {
  if ((globalThis as { __NO_STEP_NUMBERS?: boolean }).__NO_STEP_NUMBERS) return 0;
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp || lo.kind !== 'straight' || lo.tilt) continue;
      for (const up of floors[i + 1].stairs) {
        const q = numbered.get(up);
        if (!q || up.goesUp || q.kind === 'straight' || q.first.n > 3 || q.entry !== lo.entry) continue;
        const ov = Math.max(0, Math.min(lo.maxX, up.maxX) - Math.max(lo.minX, up.minX)) * Math.max(0, Math.min(lo.maxY, up.maxY) - Math.max(lo.minY, up.minY));
        const area = (s: Stair) => (s.maxX - s.minX) * (s.maxY - s.minY);
        if (ov < area(lo) * 0.6 || area(up) < area(lo) * 1.2) continue;
        Object.assign(lo, { minX: up.minX, minY: up.minY, maxX: up.maxX, maxY: up.maxY, kind: q.kind });
        if (q.turn) lo.turn = q.turn;
        if (q.kind === 'l') lo.flightWidth = q.flightWidth;
        if (q.midRun) lo.midRun = q.midRun;
        n++;
        warnings?.push(`${floors[i].level}階: 階段は、${floors[i + 1].level}階の図の段の番号から、${q.kind === 'l' ? 'かね折れ' : '折り返し'}の階段として読みました（方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  }
  return n;
}
