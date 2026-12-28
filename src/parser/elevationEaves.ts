/**
 * 立面図の屋根の線から、屋根の塊ごとの軒の高さと、辺ごとの軒・けらばの出を読む（parser/elevationRoof が、塊の掛け方を決めた線を渡す）。
 *
 * 掛け方だけを読んでいた間は、どの塊も高さは壁の天端、出は外観テイストの 1 つの値だった（軒の出 600 の寄棟が、出の無い箱に見える。
 * 緩い片流れの屋根が、図面より 100〜190mm 高い）。
 *   - 高さ: 屋根の線（屋根の上の面）が、軒側の外壁の芯を通る高さ。階の高さを立面図の寸法から読めたときだけ
 *   - 軒の出: 屋根の線の端が、塊の端の外壁の芯より外へ出ている長さ
 *   - けらばの出: 流れの正面の面で、軒先・棟の高さに引かれた水平な線の端が、外壁の芯より外へ出ている長さ
 * 切り替え: globalThis.__NO_ELEV_ROOF_TOP（高さ）・__NO_ELEV_ROOF_EAVES（出）
 */
import type { RoofHigh, Vec2 } from '../core/types';
import { ROOF_SURFACE_MM } from '../core/roofHeight';
import type { RoofLine } from './elevationWindows';

/** 面の右手の向き r に沿った線（s = 図面の座標。端 s0 < s1） */
export type SLine = RoofLine & { s0: number; s1: number; k: number };

/** 1 つの面で、塊の掛け方を決めた線 */
export interface EaveEvidence {
  kind: 'shed' | 'gable' | 'trap';
  /** 面の右手の向き（平面図の座標） */
  r: Vec2;
  /** 塊の端の外壁の芯（r に沿った座標） */
  lo: number;
  hi: number;
  lines: SLine[];
  /** この面から見て、上の階の向こうに隠れている塊の側（線の端は別の屋根のもの） */
  hidden?: Set<RoofHigh>;
}
/** 同じ塊を正面から見た面の水平な線 */
export interface FrontEvidence {
  r: Vec2;
  lo: number;
  hi: number;
  lines: SLine[];
  /** この面から見て、上の階の向こうに隠れている塊の側（線の端は別の屋根のもの） */
  hidden?: Set<RoofHigh>;
}

export const sideOf = (d: Vec2): RoofHigh => (Math.abs(d.x) >= Math.abs(d.y) ? (d.x > 0 ? 'e' : 'w') : d.y < 0 ? 'n' : 's');
const neg = (d: Vec2): Vec2 => ({ x: -d.x, y: -d.y });
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};
/** 出とみなす長さ（mm）: 壁の厚みの半分より外・1.7m まで */
const OUT_MIN = 80;
const OUT_MAX = 1700;
const zAt = (l: SLine, s: number) => l.z0 + l.k * (s - l.s0);

/** 屋根の上の面が、軒側の外壁の芯を通る高さ（GL から mm）。左右の軒の高さが違う山形は決めない */
export function eaveSurface(e: EaveEvidence): number | null {
  if (e.kind === 'shed') return zAt(e.lines[0], e.lines[0].k > 0 ? e.lo : e.hi);
  const a = zAt(e.lines[0], e.lo);
  const b = zAt(e.lines[1], e.hi);
  return Math.abs(a - b) <= 120 ? (a + b) / 2 : null;
}

/** 面ごとの高さの中央値から、塊の軒の高さ（その階の床からの mm）。面どうしで 150mm より食い違えば読まない */
export function massTopFromLines(evs: EaveEvidence[], floorMm: number): number | null {
  if ((globalThis as { __NO_ELEV_ROOF_TOP?: boolean }).__NO_ELEV_ROOF_TOP) return null;
  const zs = evs.map(eaveSurface).filter((z): z is number => z != null);
  if (!zs.length) return null;
  const z = median(zs);
  if (zs.some((v) => Math.abs(v - z) > 150)) return null;
  return Math.round(z - ROOF_SURFACE_MM - floorMm);
}

/** 辺ごとの出（mm。10 刻み） */
export function massEavesFromLines(evs: EaveEvidence[], fronts: FrontEvidence[]): Partial<Record<RoofHigh, number>> | null {
  if ((globalThis as { __NO_ELEV_ROOF_EAVES?: boolean }).__NO_ELEV_ROOF_EAVES) return null;
  const got: Partial<Record<RoofHigh, number[]>> = {};
  const put = (hid: Set<RoofHigh> | undefined, side: RoofHigh, v: number) => {
    if (!hid?.has(side) && v >= OUT_MIN && v <= OUT_MAX) (got[side] ??= []).push(v);
  };
  for (const e of evs) {
    put(e.hidden, sideOf(neg(e.r)), e.lo - Math.min(...e.lines.map((l) => l.s0)));
    put(e.hidden, sideOf(e.r), Math.max(...e.lines.map((l) => l.s1)) - e.hi);
  }
  // 正面の面: 軒先か棟（屋根の線の端の高さ）の水平な線。両端とも塊の端の外にあるものだけ
  const ends = evs.flatMap((e) => e.lines.flatMap((l) => [l.z0, l.z1]));
  for (const f of fronts) {
    const hit = f.lines.filter((l) => ends.some((z) => Math.abs(z - l.z0) <= 40) && [f.lo - l.s0, l.s1 - f.hi].every((d) => d >= -60 && d <= OUT_MAX));
    if (!hit.length) continue;
    put(f.hidden, sideOf(neg(f.r)), median(hit.map((l) => f.lo - l.s0)));
    put(f.hidden, sideOf(f.r), median(hit.map((l) => l.s1 - f.hi)));
  }
  const out: Partial<Record<RoofHigh, number>> = {};
  for (const [k, v] of Object.entries(got) as [RoofHigh, number[]][]) out[k] = Math.round(median(v) / 10) * 10;
  return Object.keys(out).length ? out : null;
}
