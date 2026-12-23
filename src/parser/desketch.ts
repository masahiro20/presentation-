/**
 * 手描き風の線（CAD の「手書き」の線種）を、まっすぐな線に戻す。
 *
 * 手描き風の図面では、1 本の線が 300〜500mm ごとに 1〜3cm ずつ揺れた折れ線になり、「まっすぐな平行線の対 = 壁」が 1 つも見つからない。
 * 折れ線の頂点が、両端を結ぶ線から 3cm 以内に収まるあいだは同じ 1 本の線とみなし、両端を結ぶ線に置き換える。
 * 角・円弧（1 か所の折れが大きい所）では切れるので、壁の角や戸の軌跡は残る。
 */
import type { Vec2 } from '../core/types';
import type { Seg } from './walls';

const TOL = 32;

/** 点 p の、線 ab からの離れ */
const off = (p: Vec2, a: Vec2, b: Vec2) => {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / L;
};
const len = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);

/** 揺れた折れ線を 1 本ずつの線にする。share = 揺れていた折れ線の長さの割合 */
export function desketch(segs: Seg[]): { segs: Seg[]; share: number } {
  const out: Seg[] = [];
  let wavy = 0;
  let total = 0;
  for (let i = 0; i < segs.length; ) {
    const s = segs[i];
    if (s.source === 'fill') {
      out.push(s);
      i++;
      continue;
    }
    const pts = [s.a, s.b];
    let j = i + 1;
    let sum = len(s.a, s.b);
    let bent = false;
    for (; j < segs.length && pts.length < 200; j++) {
      const q = segs[j];
      const e = pts[pts.length - 1];
      if (q.source === 'fill' || q.width !== s.width || q.dashed !== s.dashed || len(q.a, e) > 1) break;
      const p = pts[pts.length - 2];
      const l1 = len(p, e);
      const l2 = len(q.a, q.b);
      if (l2 < 1) continue;
      const cos = ((e.x - p.x) * (q.b.x - q.a.x) + (e.y - p.y) * (q.b.y - q.a.y)) / ((l1 || 1) * l2);
      // 25° を超える折れは角。短い線どうし（円弧・文字）は 1 か所の折れが小さくても、全体が弧になれば下の「離れ」で切れる
      if (cos < 0.906 || pts.some((v) => off(v, pts[0], q.b) > TOL)) break;
      if (cos < 0.99995) bent = true;
      pts.push(q.b);
      sum += l2;
    }
    const b = pts[pts.length - 1];
    if (pts.length > 2) out.push({ ...s, a: pts[0], b });
    else out.push(s);
    if (s.source === 'stroke') {
      total += sum;
      if (bent && len(pts[0], b) > 700) wavy += sum;
    }
    i = Math.max(j, i + 1);
  }
  return { segs: out.map(square), share: total ? wavy / total : 0 };
}

/** 手描き風のページなら、線をまっすぐに戻したページを返す。元の動きに戻す切り替え: globalThis.__NO_DESKETCH */
export function desketchedPage<P extends { segs: Seg[]; rasterMask?: unknown }>(page: P): P {
  if ((globalThis as { __NO_DESKETCH?: boolean }).__NO_DESKETCH || page.rasterMask) return page;
  const d = desketch(page.segs);
  // 普通の CAD の図面では 0〜2%、手描き風の図面では 3 割を超える
  return d.share >= 0.15 ? { ...page, segs: alignLines(d.segs) } : page;
}

/** 縦・横の線の位置を、同じ太さの近い線どうしでそろえる（柱の間ごとに 1〜2cm ずつずれた壁の面を 1 本の面に戻す） */
function alignLines(segs: Seg[]): Seg[] {
  const out = segs.map((s) => ({ ...s, a: { ...s.a }, b: { ...s.b } }));
  for (const k of ['x', 'y'] as const) {
    const by = new Map<number, Seg[]>();
    for (const s of out) {
      if (s.source === 'fill' || s.a[k] !== s.b[k] || len(s.a, s.b) < 150) continue;
      const w = Math.round(s.width * 100);
      (by.get(w) ?? by.set(w, []).get(w)!).push(s);
    }
    for (const list of by.values()) {
      list.sort((p, q) => p.a[k] - q.a[k]);
      for (let i = 0; i < list.length; ) {
        // いちばん長い線から決めるのではなく、位置の順に、始まりから 36mm・隣から 14mm 以内をひとまとまりにする
        let j = i + 1;
        while (j < list.length && list[j].a[k] - list[j - 1].a[k] <= 14 && list[j].a[k] - list[i].a[k] <= 36) j++;
        let sw = 0;
        let sv = 0;
        for (const s of list.slice(i, j)) {
          const l = len(s.a, s.b);
          sw += l;
          sv += l * s.a[k];
        }
        for (const s of list.slice(i, j)) s.a[k] = s.b[k] = sv / sw;
        i = j;
      }
    }
  }
  return out;
}

/** 縦・横にごく近い線を、中点を動かさずに縦・横にそろえる */
function square(s: Seg): Seg {
  if (s.source === 'fill') return s;
  const dx = Math.abs(s.b.x - s.a.x);
  const dy = Math.abs(s.b.y - s.a.y);
  const lim = Math.min(TOL * 1.5, Math.max(dx, dy) * 0.12);
  if (dx > dy && dy > 0 && dy < lim) {
    const y = (s.a.y + s.b.y) / 2;
    return { ...s, a: { x: s.a.x, y }, b: { x: s.b.x, y } };
  }
  if (dy > dx && dx > 0 && dx < lim) {
    const x = (s.a.x + s.b.x) / 2;
    return { ...s, a: { x, y: s.a.y }, b: { x, y: s.b.y } };
  }
  return s;
}
