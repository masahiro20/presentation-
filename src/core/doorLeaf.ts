/**
 * 開き戸の板の形（片開き・両開き・親子・折れ戸）の決まり。
 *
 * 図面の戸の記号は、板が何枚あってどこで折れるかまで描いてある（円弧 1 つ = 片開き、向かい合う円弧 = 両開き、
 * 大小の円弧 = 親子、くの字 = 折れ戸）。以前はどれも「幅いっぱいの板 1 枚の開き戸」か「引戸」になっていて、
 * クロゼットの折れ戸が引戸に、仏間の観音開きが引戸に、幅 1.2m の両開きが 1.2m の板 1 枚になっていた。
 *
 * ここでは、開口（Opening）から「板 1 枚ずつの、閉じた位置と開いた位置」を出す。3D（scene/doorLeaves3d.ts）と
 * 起こした平面図（drawings/plan.ts）が同じ形を使う。座標は開口の中だけで閉じている:
 *   t = 開口の始点から壁に沿った距離（mm）、n = 板が出る側（swingSide の側）への距離（mm）
 */
import type { DoorLeaf, Opening } from './types';

/** 開き戸の板の形。開き戸・玄関ドア以外（引戸・窓・開口）と、片開きは null */
export function leafOf(o: Pick<Opening, 'kind' | 'leaf'>): DoorLeaf | null {
  return (o.kind === 'door' || o.kind === 'entrance') && o.leaf ? o.leaf : null;
}

/** 折れ戸の板の枚数 [始点側に畳む枚数, 終点側に畳む枚数]。指定が無ければ、幅 1.2m 以上は両側 2 枚ずつ、それ未満は吊元の側に 2 枚 */
export function foldPanelsOf(o: Pick<Opening, 't0' | 't1' | 'hingeAtStart' | 'foldPanels'>): [number, number] {
  const p = o.foldPanels;
  if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
    const a = Math.max(0, Math.min(6, Math.round(p[0])));
    const b = Math.max(0, Math.min(6, Math.round(p[1])));
    if (a + b >= 2) return [a, b];
  }
  if (o.t1 - o.t0 >= 1200) return [2, 2];
  return o.hingeAtStart !== false ? [2, 0] : [0, 2];
}

/** 親子ドアの子扉（小さい方）の幅 mm。指定が無ければ開口幅の 1/3。開口幅の 15〜45% に収める */
export function subLeafOf(o: Pick<Opening, 't0' | 't1' | 'subLeaf'>): number {
  const w = o.t1 - o.t0;
  const s = o.subLeaf != null && Number.isFinite(o.subLeaf) ? o.subLeaf : w / 3;
  return Math.max(w * 0.15, Math.min(w * 0.45, s));
}

/** 開いた板が壁から出る長さ mm（片開きは開口幅。戸の先の壁との当たり・家具の逃げに使う） */
export function doorReach(o: Pick<Opening, 'kind' | 'leaf' | 't0' | 't1' | 'hingeAtStart' | 'foldPanels' | 'subLeaf'>): number {
  const w = o.t1 - o.t0;
  switch (leafOf(o)) {
    case 'double':
      return w / 2;
    case 'oyako':
      return w - subLeafOf(o);
    case 'fold': {
      const [a, b] = foldPanelsOf(o);
      return w / (a + b);
    }
    default:
      return w;
  }
}

export interface LeafPoint {
  t: number;
  n: number;
}

/** 板 1 枚: 閉じた位置（壁の線の上）と、開いた位置。c0 → c1、o0 → o1 は同じ向き（c0・o0 が吊元／折れ目の、動きの少ない側） */
export interface LeafPanel {
  c0: LeafPoint;
  c1: LeafPoint;
  o0: LeafPoint;
  o1: LeafPoint;
  /** 吊元が壁に固定されている板（開き戸の板・折れ戸のいちばん端の板）。取っ手・引手を付けない側の判定に使う */
  hinged: boolean;
  /** 取っ手を付ける板（親子の親・両開きの 2 枚・折れ戸の折れ目の手前の板） */
  handle: boolean;
}

/** 折れ戸を畳んだときの、板と壁のなす角（図面の「くの字」は 70〜80°で描かれる） */
export const FOLD_ANGLE = (75 * Math.PI) / 180;

/**
 * 板 1 枚ずつの閉じた位置・開いた位置。片開きは板 1 枚（吊元は hingeAtStart の側）。
 * swingDeg = 開き戸の板を開く角度（平面図の記号は 90、3D は 80）。width = 開口の幅 mm（枠の分を引いた幅を渡してもよい）
 */
export function leafPanels(o: Pick<Opening, 'kind' | 'leaf' | 't0' | 't1' | 'hingeAtStart' | 'foldPanels' | 'subLeaf'>, swingDeg = 90, width = o.t1 - o.t0): LeafPanel[] {
  const w = width;
  const scale = w / Math.max(1, o.t1 - o.t0);
  const th = (swingDeg * Math.PI) / 180;
  const cs = Math.cos(th);
  const sn = Math.sin(th);
  /** 吊元 h から dir（+1 = 終点の向き）へ長さ len の開き戸の板 */
  const swing = (h: number, dir: 1 | -1, len: number, handle = true): LeafPanel => ({
    c0: { t: h, n: 0 },
    c1: { t: h + dir * len, n: 0 },
    o0: { t: h, n: 0 },
    o1: { t: h + dir * len * cs, n: len * sn },
    hinged: true,
    handle,
  });
  const leaf = leafOf(o);
  if (leaf === 'double') return [swing(0, 1, w / 2), swing(w, -1, w / 2)];
  if (leaf === 'oyako') {
    const sub = subLeafOf(o) * scale;
    // 大きい方（親）が hingeAtStart の側
    return o.hingeAtStart !== false ? [swing(0, 1, w - sub), swing(w, -1, sub, false)] : [swing(0, 1, sub, false), swing(w, -1, w - sub)];
  }
  if (leaf === 'fold') {
    const [na, nb] = foldPanelsOf(o);
    const p = w / (na + nb);
    const fc = Math.cos(FOLD_ANGLE);
    const fs = Math.sin(FOLD_ANGLE);
    const out: LeafPanel[] = [];
    /** 端 h から dir の向きへ k 枚。畳むと、折れ目が壁から離れる側と壁の線の上を交互に通るジグザグになる */
    const side = (h: number, dir: 1 | -1, k: number) => {
      for (let i = 0; i < k; i++) {
        out.push({
          c0: { t: h + dir * i * p, n: 0 },
          c1: { t: h + dir * (i + 1) * p, n: 0 },
          o0: { t: h + dir * i * p * fc, n: i % 2 ? p * fs : 0 },
          o1: { t: h + dir * (i + 1) * p * fc, n: (i + 1) % 2 ? p * fs : 0 },
          hinged: i === 0,
          // 引手は、いちばん戸先に近い板
          handle: i === k - 1,
        });
      }
    };
    side(0, 1, na);
    side(w, -1, nb);
    return out;
  }
  return [o.hingeAtStart !== false ? swing(0, 1, w) : swing(w, -1, w)];
}

/** 戸の呼び名（図面の凡例・一覧に出す。お客様にも通じる言い方） */
export function leafLabel(leaf: DoorLeaf | null): string {
  return leaf === 'double' ? '両開き戸' : leaf === 'oyako' ? '親子ドア' : leaf === 'fold' ? '折れ戸' : '片開き戸';
}

/**
 * 平面図の記号（両開き・親子・折れ戸）: 開いた位置の板の線と、開き戸の戸先の軌跡（1/4 円の点列）。座標は (t, n)。
 * 両開き・親子は「向かい合う 1/4 円 2 つ」、折れ戸は「くの字」（図面の記号と同じ形）
 */
export function leafSymbol(o: Parameters<typeof leafPanels>[0], width = o.t1 - o.t0, arcSteps = 12): { leaves: [LeafPoint, LeafPoint][]; arcs: LeafPoint[][] } {
  const fold = leafOf(o) === 'fold';
  const leaves: [LeafPoint, LeafPoint][] = [];
  const arcs: LeafPoint[][] = [];
  for (const p of leafPanels(o, 90, width)) {
    leaves.push([p.o0, p.o1]);
    if (fold) continue;
    const r = Math.abs(p.c1.t - p.c0.t);
    const dir = p.c1.t >= p.c0.t ? 1 : -1;
    const arc: LeafPoint[] = [];
    for (let k = 0; k <= arcSteps; k++) {
      const a = (Math.PI / 2) * (k / arcSteps);
      arc.push({ t: p.c0.t + dir * r * Math.sin(a), n: r * Math.cos(a) });
    }
    arcs.push(arc);
  }
  return { leaves, arcs };
}
