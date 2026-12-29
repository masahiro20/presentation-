/**
 * 壁の脇に描いた、閉まった引戸（アウトセットの引戸・壁の間へ引き込む戸）。
 *
 * 描かれ方: 通り口をふさぐ細長い四角（板。2 本の線の間 20〜50mm・両端に短い線）と、その片方の端から同じ通りに続く破線（開けたときの戸の位置）。
 * 板が壁の芯から外れているので、壁の隙間の中の線としては読めず、通り口がそのまま「通り抜け」になるか、
 * となりの窓・別の通り口とひと続きの広い「窓」になって、部屋の境の戸が消えていた。
 *
 * 四角と破線の両方があるものだけを戸の印とみなし、その脇の壁の途切れ（両端が壁で終わる所）に開口を置く。
 * もとの広い開口の残りは、破線（戸の引き込み先）が沿っていれば壁、ガラスの線があれば窓のまま、壁の面の線・塗りだけなら壁に戻す。
 * 元に戻す切り替え: globalThis.__NO_OUTSET_LEAF
 */
import type { AngleGroup, DetectedOpening, Seg, WallPiece } from './walls';
import { dashTrains } from './walls';
import { tickLeaves } from './tickLeaves';

interface Ln {
  o: number;
  t0: number;
  t1: number;
  width: number;
}

export interface OutsetLeaf {
  g: number;
  /** 板の芯 */
  o: number;
  t0: number;
  t1: number;
  /** 引き込み先の破線（板の先） */
  d0: number;
  d1: number;
}

/** 角度グループの向きにほぼ平行な線（実線・破線）と、直交する短い線 */
function linesOf(grp: AngleGroup, segs: readonly Seg[]) {
  const solid: Ln[] = [];
  const fill: Ln[] = [];
  const dashed: { o: number; t0: number; t1: number }[] = [];
  // 通りの位置は mm に丸めてからつなぐ（計算の端数で並び順が入れ替わると、破線の列が切れる）
  const caps: { t: number; o0: number; o1: number }[] = [];
  for (const s of segs) {
    const ta = s.a.x * grp.u.x + s.a.y * grp.u.y;
    const tb = s.b.x * grp.u.x + s.b.y * grp.u.y;
    const oa = s.a.x * grp.n.x + s.a.y * grp.n.y;
    const ob = s.b.x * grp.n.x + s.b.y * grp.n.y;
    const dt = Math.abs(ta - tb);
    const dn = Math.abs(oa - ob);
    if (s.source === 'fill') {
      if (dn <= 3 && dt > 3) fill.push({ o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb), width: 0 });
    } else if (dn <= 3 && dt > 3) {
      const l = { o: (oa + ob) / 2, t0: Math.min(ta, tb), t1: Math.max(ta, tb) };
      if (s.dashed) dashed.push(l);
      else solid.push({ ...l, width: s.width });
    } else if (!s.dashed && dt <= 3 && dn >= 15 && dn <= 60) caps.push({ t: (ta + tb) / 2, o0: Math.min(oa, ob), o1: Math.max(oa, ob) });
  }
  return { solid, fill, dashed: [...dashed, ...dashTrains(solid.map((l) => ({ ...l, o: Math.round(l.o) })))], caps };
}

/** 板の四角＋引き込み先の破線 */
export function findOutsetLeaves(groups: AngleGroup[], segs: readonly Seg[]): OutsetLeaf[] {
  const out: OutsetLeaf[] = [];
  groups.forEach((grp, g) => {
    const { solid, dashed, caps } = linesOf(grp, segs);
    const long = solid.filter((l) => l.t1 - l.t0 >= 550 && l.t1 - l.t0 <= 1400).sort((a, b) => a.o - b.o);
    for (let i = 0; i < long.length; i++)
      for (let j = i + 1; j < long.length && long[j].o - long[i].o <= 50; j++) {
        const a = long[i];
        const b = long[j];
        if (b.o - a.o < 20 || Math.abs(a.t0 - b.t0) > 6 || Math.abs(a.t1 - b.t1) > 6) continue;
        const cap = (t: number) => caps.some((c) => Math.abs(c.t - t) <= 6 && Math.abs(c.o0 - a.o) <= 8 && Math.abs(c.o1 - b.o) <= 8);
        if (!cap(a.t0) || !cap(a.t1)) continue;
        const L = a.t1 - a.t0;
        // 同じ通りに続く破線: 板の端から始まり、板の反対側へは出ない
        for (const side of [-1, 1] as const) {
          const end = side < 0 ? a.t0 : a.t1;
          const run = dashed.filter((d) => d.o > a.o - 12 && d.o < b.o + 12 && Math.abs((side < 0 ? d.t1 : d.t0) - end) <= 80).sort((x, y) => y.t1 - y.t0 - (x.t1 - x.t0))[0];
          if (!run || run.t1 - run.t0 < L * 0.5 || run.t1 - run.t0 > L * 1.4) continue;
          const { t0: d0, t1: d1 } = run;
          if (!out.some((q) => q.g === g && Math.abs(q.o - (a.o + b.o) / 2) < 30 && Math.abs(q.t0 - a.t0) < 30)) out.push({ g, o: (a.o + b.o) / 2, t0: a.t0, t1: a.t1, d0, d1 });
          break;
        }
      }
    // 真ん中に目盛りの付いた 1 本線の板（tickLeaves.ts）。引き込み先の破線は、描かれていれば使う
    for (const l of tickLeaves(segs, grp.u, grp.n)) {
      if (out.some((q) => q.g === g && Math.abs(q.o - l.o) < 30 && Math.abs(q.t0 - l.t0) < 30)) continue;
      const L = l.t1 - l.t0;
      const run = dashed.find((d) => Math.abs(d.o - l.o) < 12 && Math.min(Math.abs(d.t1 - l.t0), Math.abs(d.t0 - l.t1)) <= 100 && d.t1 - d.t0 >= L * 0.5 && d.t1 - d.t0 <= L * 1.4);
      out.push({ g, o: l.o, t0: l.t0, t1: l.t1, d0: run?.t0 ?? l.t0, d1: run?.t1 ?? l.t0 });
    }
  });
  return out;
}

/** 戸の印の脇の壁の途切れに、開口を置く（pieces・openings を書き換える）。置いた数を返す */
export function placeOutsetDoors(groups: AngleGroup[], pieces: WallPiece[], openings: DetectedOpening[], segs: readonly Seg[]): number {
  if ((globalThis as { __NO_OUTSET_LEAF?: boolean }).__NO_OUTSET_LEAF) return 0;
  let n = 0;
  for (const lf of findOutsetLeaves(groups, segs)) {
    const grp = groups[lf.g];
    /** 芯 o の壁の通りをふさいでいる区間（同じ向きの壁片と、横切る壁） */
    const solidAt = (o: number, d: number): [number, number][] => {
      const iv: [number, number][] = [];
      for (const p of pieces) {
        if (p.g === lf.g) {
          if (Math.abs(p.o - o) <= 80) iv.push([p.t0, p.t1]);
          continue;
        }
        const q = groups[p.g];
        if (Math.abs(q.u.x * grp.u.x + q.u.y * grp.u.y) > 0.1) continue;
        const pt = (t: number) => ({ x: q.u.x * t + q.n.x * p.o, y: q.u.y * t + q.n.y * p.o });
        const a = pt(p.t0);
        const b = pt(p.t1);
        const oa = a.x * grp.n.x + a.y * grp.n.y;
        const ob = b.x * grp.n.x + b.y * grp.n.y;
        if (Math.max(oa, ob) < o - d / 2 - 5 || Math.min(oa, ob) > o + d / 2 + 5) continue;
        const t = a.x * grp.u.x + a.y * grp.u.y;
        iv.push([t - p.d / 2, t + p.d / 2]);
      }
      return iv.sort((x, y) => x[0] - y[0]);
    };
    // 板の脇の壁の通り: 板が壁の面から 80mm 以内にあり、板の端のどちらかの近くで終わる壁片
    const cands = pieces
      .filter((p) => p.g === lf.g && p.d >= 60 && Math.abs(p.o - lf.o) <= p.d / 2 + 80 && Math.min(Math.abs(p.t1 - lf.t0), Math.abs(p.t0 - lf.t1)) <= 150)
      .sort((a, b) => Math.abs(a.o - lf.o) - Math.abs(b.o - lf.o));
    for (const c of cands) {
      const iv = solidAt(c.o, c.d);
      const mid = (lf.t0 + lf.t1) / 2;
      if (iv.some(([x, y]) => x < mid && y > mid)) continue;
      const lo = Math.max(...iv.filter(([, y]) => y <= mid).map(([, y]) => y));
      const hi = Math.min(...iv.filter(([x]) => x >= mid).map(([x]) => x));
      // 両端が壁で終わる。板は通り口をふさぐ大きさ
      if (Math.abs(lo - lf.t0) > 150 || Math.abs(hi - lf.t1) > 150 || hi - lo < 450) continue;
      const over = openings.filter((op) => op.g === lf.g && Math.abs(op.o - c.o) <= 80 && op.t0 < hi - 20 && op.t1 > lo + 20);
      // もう戸・窓として読めている（同じ幅の開口が 1 つ）
      if (over.length === 1 && over[0].kind !== 'open' && over[0].t1 - over[0].t0 <= hi - lo + 200) break;
      if (over.some((op) => op.kind === 'door')) break;
      for (const op of over) {
        openings.splice(openings.indexOf(op), 1);
        // 残り: 壁でふさがった所を除く
        let rest: [number, number][] = [[op.t0, op.t1]];
        for (const [x, y] of [...iv, [lo, hi] as [number, number]]) rest = rest.flatMap(([a, b]) => (y <= a || x >= b ? [[a, b] as [number, number]] : ([[a, Math.max(a, x)], [Math.min(b, y), b]] as [number, number][]))).filter(([a, b]) => b - a >= 250);
        for (const [a, b] of rest) {
          const { solid, fill } = linesOf(grp, segs);
          const cover = (ls: Ln[]) => {
            let len = 0;
            let at = a;
            for (const l of ls.sort((x, y) => x.t0 - y.t0)) {
              const s = Math.max(at, l.t0);
              const e = Math.min(b, l.t1);
              if (e > s) {
                len += e - s;
                at = e;
              }
            }
            return len / (b - a);
          };
          const glass = cover(solid.filter((l) => Math.abs(l.o - op.o) < op.d * 0.3)) >= 0.7;
          const bothFaces = (ls: Ln[]) => [-1, 1].every((sg) => cover(ls.filter((l) => Math.abs(l.o - op.o - (sg * op.d) / 2) <= 15)) >= 0.85);
          // 残りが 60cm に満たず、壁の塗りの輪郭が両面に通っていれば、中に線があっても壁（となりの壁の面の線がガラスに見えている）
          const pocket = Math.min(b, lf.d1) - Math.max(a, lf.d0) >= (b - a) * 0.4;
          if (pocket || (glass ? b - a < 600 && bothFaces(fill) : bothFaces(solid) || bothFaces(fill))) pieces.push({ g: op.g, o: op.o, d: op.d, t0: a, t1: b });
          else openings.push({ ...op, t0: a, t1: b, ...(glass ? {} : { kind: 'open' as const, confidence: 0.5 }) });
        }
      }
      openings.push({ g: lf.g, o: c.o, d: c.d, t0: lo, t1: hi, kind: 'window', confidence: 0.85 });
      n++;
      break;
    }
  }
  return n;
}
