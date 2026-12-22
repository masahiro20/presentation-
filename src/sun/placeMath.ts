/**
 * 建物の配置（動かす・回す・大きさを変える・足す）の計算。画面を持たない純粋な関数だけ。
 * 日照だけの画面（地図・3D）と本体の日照（3D）が同じものを使うので、どこで触っても同じ動き・同じ吸い付きになる。
 *
 * 座標は東・北 (m)。向き rotDeg は幅（棟・長手）の軸の方位（真北から時計回り。0 = 南北、90 = 東西。plannedHouse.ts と同じ）。
 */
import { plannedAxes, plannedFootprint, plannedLocalToEN, PLANNED_MAX_SIZE, PLANNED_MIN_SIZE, type EN } from './plannedHouse';

export interface PlaceBox {
  ce: number;
  cn: number;
  rotDeg: number;
  width: number;
  depth: number;
}

/** 吸い付く向き。建物は直角なので、90° おきのどれでも合う */
export interface SnapTarget {
  deg: number;
  label: string;
}

/** この角度まで近づいたら吸い付く（度） */
export const SNAP_ROT_DEG = 4;
/** 角のつまみで変えられる最小の辺 (m)。数字の入力では 1 m まで入る */
export const RESIZE_MIN_M = 2;
/** つまみを押せる広さ（画面の半径 px）: マウス／指 */
export const HANDLE_HIT_PX = { mouse: 14, touch: 22 } as const;
/** 押してからこれだけ動いたらドラッグとみなす (px): マウス／指（指は押しただけでも数 px ずれる） */
export const DRAG_START_PX = { mouse: 3, touch: 9 } as const;

const norm360 = (d: number) => ((d % 360) + 360) % 360;
const round = (v: number, step: number) => Math.round(v / step) * step;
const r2 = (v: number) => Math.round(v * 100) / 100;
/** 0 以上 360 未満・0.01° に丸める */
export const cleanDeg = (d: number) => {
  const r = r2(norm360(d));
  return r >= 360 ? 0 : r;
};

/** a から b への回り（−180 以上 180 未満。時計回りが +） */
export function turnDeg(a: number, b: number): number {
  return ((((b - a + 180) % 360) + 360) % 360) - 180;
}

/** 2 つの向きの差を、直角の建物として見たときの差（−45 以上 45 未満） */
export function squareTurnDeg(a: number, b: number): number {
  return ((((b - a + 45) % 90) + 90) % 90) - 45;
}

/** 中心から点への方位（真北から時計回り）。中心と同じ所なら null */
export function bearingFrom(c: EN, p: EN): number | null {
  const e = p.e - c.e;
  const n = p.n - c.n;
  if (Math.hypot(e, n) < 1e-6) return null;
  return norm360((Math.atan2(e, n) * 180) / Math.PI);
}

export interface SnapResult {
  deg: number;
  /** 吸い付いた相手（無ければ null） */
  label: string | null;
}

/**
 * 向きを吸い付ける: いちばん近い相手が tol 以内ならその向き（同じ近さなら先に並んでいる方）、無ければ 1° に丸める。
 * free（Shift を押している間）は吸い付かず 0.1° ずつ
 */
export function snapRotation(deg: number, targets: readonly SnapTarget[], opts: { free?: boolean; tol?: number } = {}): SnapResult {
  if (opts.free) return { deg: cleanDeg(round(deg, 0.1)), label: null };
  const tol = opts.tol ?? SNAP_ROT_DEG;
  let best: { d: number; label: string } | null = null;
  for (const t of targets) {
    const d = squareTurnDeg(deg, t.deg);
    if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d) - 1e-6)) best = { d, label: t.label };
  }
  if (best) return { deg: cleanDeg(deg + best.d), label: best.label };
  return { deg: cleanDeg(round(deg, 1)), label: null };
}

/** 今の向きがそろっている相手の名前（0.2° 以内。無ければ null） */
export function alignedLabel(deg: number, targets: readonly SnapTarget[]): string | null {
  for (const t of targets) if (Math.abs(squareTurnDeg(deg, t.deg)) <= 0.2) return t.label;
  return null;
}

/** 回すドラッグ: つかんだ点と今の点（中心から見た方位の差）だけ回す */
export function rotateBox(box: PlaceBox, from: EN, to: EN, targets: readonly SnapTarget[], free = false): SnapResult {
  const c = { e: box.ce, n: box.cn };
  const a = bearingFrom(c, from);
  const b = bearingFrom(c, to);
  if (a == null || b == null) return { deg: cleanDeg(box.rotDeg), label: null };
  return snapRotation(box.rotDeg + turnDeg(a, b), targets, { free });
}

/** 角の番号（plannedFootprint の順）→ 幅・奥行のどちら側か */
export const CORNER_SIGNS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

/**
 * 角のドラッグ: 向かいの角を止めたまま大きさを変える。つかんだ点の動きだけ角を動かすので、つまみの端をつかんでも飛ばない。
 * 0.1 m ずつ（free は 0.01 m ずつ）
 */
export function resizeBox(box: PlaceBox, corner: number, from: EN, to: EN, opts: { free?: boolean; min?: number } = {}): PlaceBox {
  const [su, sv] = CORNER_SIGNS[corner] ?? CORNER_SIGNS[2];
  const { u, v } = plannedAxes(box.rotDeg);
  const de = to.e - from.e;
  const dn = to.n - from.n;
  // 小さい家（数字で 1 m などにした）をつかんだだけで大きくならないように、下限は今の大きさまで下げる
  const lim = (cur: number, d: number) => {
    const lo = Math.max(PLANNED_MIN_SIZE, Math.min(opts.min ?? RESIZE_MIN_M, cur));
    return Math.max(lo, Math.min(PLANNED_MAX_SIZE, r2(round(cur + d, opts.free ? 0.01 : 0.1))));
  };
  const width = lim(box.width, su * (de * u.e + dn * u.n));
  const depth = lim(box.depth, sv * (de * v.e + dn * v.n));
  const c = plannedLocalToEN(box, (su * (width - box.width)) / 2, (sv * (depth - box.depth)) / 2);
  return { ...box, ce: c.e, cn: c.n, width, depth };
}

/** 動かすドラッグ（中心を 0.01 m に丸める） */
export function moveBox(box: PlaceBox, from: EN, to: EN): PlaceBox {
  return { ...box, ce: r2(box.ce + to.e - from.e), cn: r2(box.cn + to.n - from.n) };
}

/** 回すつまみの位置: 幅の軸に直角な側（side = 1 で向き 90° のとき北）の壁から gap (m) 離れた所 */
export function knobEN(box: PlaceBox, gap: number, side: 1 | -1 = 1): EN {
  return plannedLocalToEN(box, 0, side * (box.depth / 2 + gap));
}

/** 角の位置（plannedFootprint の順） */
export function boxCorners(box: PlaceBox): EN[] {
  return plannedFootprint(box);
}

/** 点が家の足元の中か（margin だけ外側まで） */
export function insideBox(box: PlaceBox, p: EN, margin = 0): boolean {
  const { u, v } = plannedAxes(box.rotDeg);
  const e = p.e - box.ce;
  const n = p.n - box.cn;
  return Math.abs(e * u.e + n * u.n) <= box.width / 2 + margin && Math.abs(e * v.e + n * v.n) <= box.depth / 2 + margin;
}

/** 線（敷地の辺・道路）の向き。短い辺（角切りなど）は使わず、直角で同じ向きは 1 つに。長い順 */
export function lineTargets(lines: readonly (readonly EN[])[], label: string, opts: { closed?: boolean; minLen?: number } = {}): SnapTarget[] {
  const minLen = opts.minLen ?? 2;
  const all: { deg: number; len: number }[] = [];
  for (const l of lines) {
    const n = opts.closed ? l.length : l.length - 1;
    for (let i = 0; i < n; i++) {
      const a = l[i];
      const b = l[(i + 1) % l.length];
      const len = Math.hypot(b.e - a.e, b.n - a.n);
      const deg = bearingFrom(a, b);
      if (deg != null && len >= minLen) all.push({ deg: deg % 180, len });
    }
  }
  all.sort((a, b) => b.len - a.len);
  const out: SnapTarget[] = [];
  for (const a of all) if (!out.some((t) => Math.abs(squareTurnDeg(t.deg, a.deg)) < 0.5)) out.push({ deg: a.deg, label });
  return out;
}

/** 点から折れ線までの距離 (m) */
export function distToLine(p: EN, l: readonly EN[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i];
    const b = l[i + 1];
    const de = b.e - a.e;
    const dn = b.n - a.n;
    const L2 = de * de + dn * dn;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.e - a.e) * de + (p.n - a.n) * dn) / L2)) : 0;
    best = Math.min(best, Math.hypot(p.e - a.e - de * t, p.n - a.n - dn * t));
  }
  return best;
}

/** 近くの道路の向き: near から radius (m) 以内を通る線分だけ（遠くの別の道路に吸い付かないように） */
export function roadTargets(roads: readonly (readonly EN[])[], near: EN, radius = 30): SnapTarget[] {
  const segs: EN[][] = [];
  for (const r of roads) for (let i = 0; i + 1 < r.length; i++) if (distToLine(near, [r[i], r[i + 1]]) <= radius) segs.push([r[i], r[i + 1]]);
  return lineTargets(segs, '道路');
}

/** 吸い付く相手をまとめる（敷地の辺 → 道路 → 計画の建物 → 真北の順。重なる向きは先の名前を残す） */
export function snapTargets(o: { site?: readonly EN[] | null; roads?: readonly (readonly EN[])[] | null; near?: EN; building?: number | null }): SnapTarget[] {
  const list: SnapTarget[] = [];
  if (o.site && o.site.length >= 3) list.push(...lineTargets([o.site], '敷地の辺', { closed: true }));
  if (o.roads?.length) list.push(...roadTargets(o.roads, o.near ?? { e: 0, n: 0 }));
  if (o.building != null && Number.isFinite(o.building)) list.push({ deg: o.building, label: '計画の建物' });
  list.push({ deg: 0, label: '真北' });
  const out: SnapTarget[] = [];
  for (const t of list) if (!out.some((x) => Math.abs(squareTurnDeg(x.deg, t.deg)) < 0.05)) out.push(t);
  return out;
}

/** 向きの表示（「92°・敷地の辺にそろう」） */
export function rotText(deg: number, label: string | null): string {
  const v = Math.round(norm360(deg) * 10) / 10;
  return `${v >= 360 ? 0 : v}°${label ? `・${label}にそろう` : ''}`;
}

/** 大きさの表示（「9.1 × 7.3 m」） */
export function sizeText(b: Pick<PlaceBox, 'width' | 'depth'>): string {
  const f = (v: number) => v.toFixed(Math.abs(v * 10 - Math.round(v * 10)) < 1e-6 ? 1 : 2);
  return `${f(b.width)} × ${f(b.depth)} m`;
}

/** 動かした量の表示（「北へ 1.2 m・東へ 0.4 m」） */
export function moveText(de: number, dn: number): string {
  const p: string[] = [];
  if (Math.abs(dn) >= 0.05) p.push(`${dn > 0 ? '北' : '南'}へ ${Math.abs(dn).toFixed(1)} m`);
  if (Math.abs(de) >= 0.05) p.push(`${de > 0 ? '東' : '西'}へ ${Math.abs(de).toFixed(1)} m`);
  return p.join('・') || '0.0 m';
}

/** 東・北での変換 before → after（e' = ee·e + en·n + te、n' = ne·e + nn·n + tn） */
export function boxTransform(before: PlaceBox, after: PlaceBox): { ee: number; en: number; ne: number; nn: number; te: number; tn: number } {
  const a = plannedAxes(before.rotDeg);
  const b = plannedAxes(after.rotDeg);
  const sw = before.width > 0 ? after.width / before.width : 1;
  const sd = before.depth > 0 ? after.depth / before.depth : 1;
  const ee = sw * b.u.e * a.u.e + sd * b.v.e * a.v.e;
  const en = sw * b.u.e * a.u.n + sd * b.v.e * a.v.n;
  const ne = sw * b.u.n * a.u.e + sd * b.v.n * a.v.e;
  const nn = sw * b.u.n * a.u.n + sd * b.v.n * a.v.n;
  return { ee, en, ne, nn, te: after.ce - ee * before.ce - en * before.cn, tn: after.cn - ne * before.ce - nn * before.cn };
}

/**
 * boxTransform を 3D の 4×4 行列（列優先）で。動かしている間、家を作り直さずにメッシュだけ付いてこさせる。
 * toWorld = 東・北 (m) → 3D の x・z（日照だけの画面は x = 東・z = 南、本体は図面の向きに回っている）
 */
export function previewMatrix(before: PlaceBox, after: PlaceBox, toWorld: (e: number, n: number) => { x: number; z: number }): number[] {
  const t = boxTransform(before, after);
  const o = toWorld(0, 0);
  const e1 = toWorld(1, 0);
  const n1 = toWorld(0, 1);
  // 東・北の単位ベクトル（3D の x・z）
  const E = { x: e1.x - o.x, z: e1.z - o.z };
  const N = { x: n1.x - o.x, z: n1.z - o.z };
  const map = (x: number, z: number) => {
    const e = (x - o.x) * E.x + (z - o.z) * E.z;
    const n = (x - o.x) * N.x + (z - o.z) * N.z;
    const e2 = t.ee * e + t.en * n + t.te;
    const n2 = t.ne * e + t.nn * n + t.tn;
    return { x: o.x + E.x * e2 + N.x * n2, z: o.z + E.z * e2 + N.z * n2 };
  };
  const p0 = map(0, 0);
  const px = map(1, 0);
  const pz = map(0, 1);
  return [px.x - p0.x, 0, px.z - p0.z, 0, 0, 1, 0, 0, pz.x - p0.x, 0, pz.z - p0.z, 0, p0.x, 0, p0.z, 1];
}
