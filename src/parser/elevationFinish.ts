/**
 * 立面図から、外壁の仕上げの違う範囲（色分け・張り分け）と、縦格子を読む。
 *
 * 立面図の仕上げの描き方の決まり:
 *   - 範囲に斜線・点々を敷く（45° の短い線・平行な斜線）: 「ここは違う仕上げ」。素材の名前は書かれないことが多い
 *   - 等しい間隔の水平な線を敷く: 横葺き・横張りの板（金属・サイディング）
 *   - ③④ の番号を引き出す: 外部仕上表の「外壁③」「外壁④」の欄の材料
 *   - 縦の細い四角（上下が閉じた桟）が等しい間隔で並ぶ: 縦格子
 *
 * 家じゅうが同じ模様（ほとんどの面積を覆う）なら張り分けではないので、範囲は作らない。
 * 素材の名前が決まらない範囲は 'unknown' とし、3D は控えめな差で見せて「要確認」に出す。
 *
 * 読み取りは 2 段: 図の中の座標（readFacadeMarks。平面図は要らない）→ 平面図の面へ当てる（placeFacade）。
 * globalThis.__NO_FACADE_ZONES = true で元の動き（全面が同じ仕上げ・格子なし）。
 */
import type { FacadeLattice, FacadeReading, FacadeZone, Floor, Vec2 } from '../core/types';
import type { PageVectors, RawSegment } from './pdfExtract';
import { AXES, facadeExtent, type ElevationView } from './elevationWindows';
import type { PlacedView } from './elevationRoof';

/** 図の中の範囲（u: 外形の左から mm、z: GL から mm） */
export interface FacadeMark {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
  pattern: 'hatch' | 'courses';
  /** 引き出した番号（①〜⑨） */
  mark?: string;
}
export interface FacadeMarks {
  zones: FacadeMark[];
  lattices: { u0: number; u1: number; z0: number; z1: number; count: number; slat: number }[];
}

interface Line {
  u0: number;
  z0: number;
  u1: number;
  z1: number;
}

const CELL = 25;
/** 壁として読む高さの上限（棟まで） */
const TOP = 13000;
const off = () => !!(globalThis as { __NO_FACADE_ZONES?: boolean }).__NO_FACADE_ZONES;

/** 升の絵 */
class Mask {
  readonly w: number;
  readonly h: number;
  readonly on: Uint8Array;
  constructor(readonly width: number, readonly height: number) {
    this.w = Math.ceil(width / CELL) + 2;
    this.h = Math.ceil(height / CELL) + 2;
    this.on = new Uint8Array(this.w * this.h);
  }
  /** 半径 r 升の四角で太らせて、同じだけ細らせる（線と線の間を埋める） */
  close(r: number) {
    const pass = (src: Uint8Array, val: 0 | 1) => {
      const mid = new Uint8Array(src.length);
      const out = new Uint8Array(src.length);
      // 横・縦に分けて、幅 2r+1 の中に val があるか
      for (let y = 0; y < this.h; y++) {
        let last = -1e9;
        for (let x = 0; x < this.w + r; x++) {
          if (x < this.w && src[y * this.w + x] === val) last = x;
          if (x - r >= 0 && last >= x - 2 * r) mid[y * this.w + x - r] = 1;
        }
      }
      for (let x = 0; x < this.w; x++) {
        let last = -1e9;
        for (let y = 0; y < this.h + r; y++) {
          if (y < this.h && mid[y * this.w + x]) last = y;
          if (y - r >= 0 && last >= y - 2 * r) out[(y - r) * this.w + x] = 1;
        }
      }
      return out;
    };
    const grown = pass(this.on, 1);
    const hole = pass(grown, 0);
    for (let i = 0; i < this.on.length; i++) this.on[i] = hole[i] ? 0 : 1;
  }
  /** つながった塊 */
  blobs(): number[][] {
    const seen = new Uint8Array(this.on.length);
    const out: number[][] = [];
    for (let i = 0; i < this.on.length; i++) {
      if (!this.on[i] || seen[i]) continue;
      const list = [i];
      seen[i] = 1;
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        const x = c % this.w;
        for (const n of [x > 0 ? c - 1 : -1, x < this.w - 1 ? c + 1 : -1, c - this.w, c + this.w]) {
          if (n < 0 || n >= this.on.length || seen[n] || !this.on[n]) continue;
          seen[n] = 1;
          list.push(n);
        }
      }
      out.push(list);
    }
    return out;
  }
}

/** 塊を、縦の帯（同じ高さの範囲が続く列）の四角に分ける */
function rectsOf(m: Mask, blob: number[], tol: number): { u0: number; u1: number; z0: number; z1: number }[] {
  const col = new Map<number, { lo: number; hi: number }>();
  for (const c of blob) {
    const x = c % m.w;
    const y = (c - x) / m.w;
    const k = col.get(x);
    if (!k) col.set(x, { lo: y, hi: y });
    else {
      k.lo = Math.min(k.lo, y);
      k.hi = Math.max(k.hi, y);
    }
  }
  const xs = [...col.keys()].sort((a, b) => a - b);
  const out: { u0: number; u1: number; z0: number; z1: number }[] = [];
  let run: { x0: number; x1: number; los: number[]; his: number[] } | null = null;
  const med = (l: number[]) => [...l].sort((a, b) => a - b)[l.length >> 1];
  const flush = () => {
    if (run) out.push({ u0: run.x0 * CELL, u1: (run.x1 + 1) * CELL, z0: med(run.los) * CELL, z1: (med(run.his) + 1) * CELL });
    run = null;
  };
  for (const x of xs) {
    const k = col.get(x)!;
    const cur = run as { x0: number; x1: number; los: number[]; his: number[] } | null;
    if (cur && x === cur.x1 + 1 && Math.abs(k.lo - med(cur.los)) * CELL <= tol && Math.abs(k.hi - med(cur.his)) * CELL <= tol) {
      cur.x1 = x;
      cur.los.push(k.lo);
      cur.his.push(k.hi);
    } else {
      flush();
      run = { x0: x, x1: x, los: [k.lo], his: [k.hi] };
    }
  }
  flush();
  // 端のかすれ・斜線の角の三角でできた細い帯は、高さの近い隣へ寄せる（高さの違う細い帯＝窓の間の壁は残す）
  const gap = (a: (typeof out)[number], b: (typeof out)[number]) => Math.max(Math.abs(a.z0 - b.z0), Math.abs(a.z1 - b.z1));
  for (let i = 0; i < out.length; i++) {
    const q = out[i];
    const wide = q.u1 - q.u0;
    if (out.length < 2 || wide > 220) continue;
    const [l, r] = [out[i - 1], out[i + 1]];
    const to = !l ? r : !r ? l : gap(l, q) <= gap(r, q) ? l : r;
    if (gap(to, q) > (wide <= 60 ? Infinity : 300)) continue;
    to.u0 = Math.min(to.u0, q.u0);
    to.u1 = Math.max(to.u1, q.u1);
    out.splice(i--, 1);
  }
  return out;
}

/** 斜線・点々を敷いた範囲。長い斜線（1.6m 超）は、屋根の勾配・破風の 2〜4 本と間違えないよう、平行な線が多い所だけ */
function hatchRects(lines: Line[], width: number): Omit<FacadeMark, 'mark'>[] {
  // 向きごと（45° の ± ）に、平行な線が 150mm の中に 3 本以上ある所
  const m = new Mask(width, TOP);
  for (const sign of [1, -1]) {
    const fam = lines.filter((l) => {
      const du = l.u1 - l.u0;
      const dz = l.z1 - l.z0;
      const L = Math.hypot(du, dz);
      const a = Math.abs(Math.atan2(dz, du));
      return L >= 15 && L <= 9000 && a > 0.52 && a < 1.05 && Math.sign(dz) === sign;
    });
    if (fam.length < 6) continue;
    // 線の番号を升に書き、升のまわりに別の線が何本あるかを数える
    const B = 150;
    const at = new Map<number, Set<number>>();
    fam.forEach((l, i) => {
      const n = Math.max(1, Math.ceil(Math.hypot(l.u1 - l.u0, l.z1 - l.z0) / 40));
      for (let k = 0; k <= n; k++) {
        const u = l.u0 + ((l.u1 - l.u0) * k) / n;
        const z = l.z0 + ((l.z1 - l.z0) * k) / n;
        const key = Math.floor(u / B) * 1000 + Math.floor(z / B);
        const s = at.get(key);
        if (s) s.add(i);
        else at.set(key, new Set([i]));
      }
    });
    const angle = fam.map((l) => Math.atan2(l.z1 - l.z0, l.u1 - l.u0));
    // となりの平行な線（向きの差 2° 以内）までの、直角方向の距離。同じ直線の上に並ぶもの（破線の切れ端）は数えない
    const beside = fam.map((l, i) => {
      const n = Math.max(1, Math.ceil(Math.hypot(l.u1 - l.u0, l.z1 - l.z0) / B));
      const near = new Set<number>();
      for (let k = 0; k <= n; k++) {
        const cu = Math.floor((l.u0 + ((l.u1 - l.u0) * k) / n) / B);
        const cz = Math.floor((l.z0 + ((l.z1 - l.z0) * k) / n) / B);
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (const o of at.get((cu + x) * 1000 + cz + z) ?? []) near.add(o);
      }
      const [sin, cos] = [Math.sin(angle[i]), Math.cos(angle[i])];
      return [...near]
        .filter((o) => o !== i && Math.abs(angle[o] - angle[i]) < 0.035)
        .map((o) => ({ o, d: (l.u0 - fam[o].u0) * sin - (l.z0 - fam[o].z0) * cos }))
        .filter((x) => Math.abs(x.d) > 12 && Math.abs(x.d) < 260);
    });
    const good = new Set<number>();
    beside.forEach((b, i) => {
      if (b.filter((x, k) => !b.slice(0, k).some((y) => Math.abs(x.d - y.d) < 12)).length >= (Math.hypot(fam[i].u1 - fam[i].u0, fam[i].z1 - fam[i].z0) > 1600 ? 5 : 3)) good.add(i);
    });
    // 敷いた範囲の端の 1〜2 本（となりが足りない）も、敷いた線の続きとして入れる
    for (let pass = 0; pass < 2; pass++) for (const i of [...good]) for (const x of beside[i]) good.add(x.o);
    for (const i of good) {
      const l = fam[i];
      const n = Math.max(1, Math.ceil(Math.hypot(l.u1 - l.u0, l.z1 - l.z0) / CELL) * 2);
      for (let k = 0; k <= n; k++) {
        const x = Math.floor((l.u0 + ((l.u1 - l.u0) * k) / n) / CELL);
        const y = Math.floor((l.z0 + ((l.z1 - l.z0) * k) / n) / CELL);
        if (x >= 0 && y >= 0 && x < m.w && y < m.h) m.on[y * m.w + x] = 1;
      }
    }
  }
  m.close(3);
  const out: Omit<FacadeMark, 'mark'>[] = [];
  for (const b of m.blobs()) {
    if (b.length * CELL * CELL < 40000) continue;
    for (const r of rectsOf(m, b, 60)) out.push({ ...r, pattern: 'hatch' });
  }
  // 範囲の端は、すぐ近くに引かれた縁の線（窓枠・壁の角・見切り）へそろえる
  const vs = lines.filter((l) => Math.abs(l.u1 - l.u0) < 3 && Math.abs(l.z1 - l.z0) >= 200);
  const hs = lines.filter((l) => Math.abs(l.z1 - l.z0) < 3 && l.u1 - l.u0 >= 100);
  const pick = (v: number, c: number[]) => {
    const best = c.reduce((b, x) => (Math.abs(x - v) < Math.abs(b - v) ? x : b), Infinity);
    return Math.abs(best - v) <= 70 ? best : v;
  };
  for (const r of out) {
    const v = vs.filter((l) => Math.min(r.z1, Math.max(l.z0, l.z1)) - Math.max(r.z0, Math.min(l.z0, l.z1)) > (r.z1 - r.z0) * 0.4).map((l) => (l.u0 + l.u1) / 2);
    const h = hs.filter((l) => Math.min(r.u1, l.u1) - Math.max(r.u0, l.u0) > (r.u1 - r.u0) * 0.4).map((l) => (l.z0 + l.z1) / 2);
    const [u0, u1, z0, z1] = [pick(r.u0, v), pick(r.u1, v), pick(r.z0, h), pick(r.z1, h)];
    if (u1 - u0 > 30) Object.assign(r, { u0, u1 });
    if (z1 - z0 > 30) Object.assign(r, { z0, z1 });
  }
  return out;
}

/** 等しい間隔の水平な線を敷いた範囲（横葺き・横張り） */
function courseRects(lines: Line[], width: number, windows: { u0: number; u1: number; z0: number; z1: number }[]): Omit<FacadeMark, 'mark'>[] {
  const hs = lines.filter((l) => Math.abs(l.z1 - l.z0) < 4 && l.u1 - l.u0 >= 60).map((l) => ({ z: (l.z0 + l.z1) / 2, u0: Math.max(0, l.u0), u1: Math.min(width, l.u1) }));
  const levels: number[] = [];
  for (const z of hs.map((h) => h.z).sort((a, b) => a - b)) if (!levels.length || z - levels[levels.length - 1] > 12) levels.push(z);
  // 全部の段がのる間隔と位相: 隣り合う差の最頻値
  const best = { pitch: 0, phase: 0, n: 0 };
  for (let i = 0; i < levels.length; i++)
    for (let j = i + 1; j < Math.min(levels.length, i + 6); j++) {
      const p = levels[j] - levels[i];
      if (p < 60 || p > 460) continue;
      let n = 0;
      let last = levels[i];
      let pp = p;
      for (let k = 1; ; k++) {
        const want = last + pp;
        const hit = levels.find((z) => Math.abs(z - want) <= 8);
        if (hit == null) break;
        n++;
        last = hit;
        pp = (last - levels[i]) / k;
      }
      if (n > best.n) Object.assign(best, { pitch: pp, phase: levels[i], n });
    }
  if (best.n < 6) return [];
  const { pitch, phase } = best;
  const onGrid = hs
    .map((h) => ({ ...h, k: Math.round((h.z - phase) / pitch) }))
    .filter((h) => Math.abs(h.z - phase - h.k * pitch) <= 10);
  // れんが・タイルの目地: 段の間を縦の短い線が渡っている → 横張りではない
  const stubs = lines.filter((l) => Math.abs(l.u1 - l.u0) < 4 && Math.abs(l.z1 - l.z0) >= 40 && Math.abs(l.z1 - l.z0) <= pitch * 1.1).length;
  if (stubs > Math.max(40, onGrid.length * 0.8)) return [];
  const m = new Mask(width, TOP);
  const byRow = new Map<number, typeof onGrid>();
  for (const h of onGrid) byRow.set(h.k, [...(byRow.get(h.k) ?? []), h]);
  const covers = (k: number, u: number) => (byRow.get(k) ?? []).some((h) => u >= h.u0 - 2 && u <= h.u1 + 2);
  const inWindow = (u: number, z: number) => windows.some((w) => u >= w.u0 - 40 && u <= w.u1 + 40 && z >= w.z0 - 60 && z <= w.z1 + 60);
  const ks = [...byRow.keys()];
  const [k0, k1] = [Math.min(...ks), Math.max(...ks)];
  for (let x = 0; x < m.w; x++) {
    const u = (x + 0.5) * CELL;
    const on: number[] = [];
    for (let k = k0; k <= k1; k++) if (covers(k, u) || inWindow(u, phase + k * pitch)) on.push(k);
    // 続いた段が 3 つ以上（窓の中だけの段は数えない）
    for (let i = 0; i < on.length; ) {
      let j = i;
      while (j + 1 < on.length && on[j + 1] === on[j] + 1) j++;
      const run = on.slice(i, j + 1);
      while (run.length && !covers(run[0], u)) run.shift();
      while (run.length && !covers(run[run.length - 1], u)) run.pop();
      if (run.length >= 3) {
        const y0 = Math.max(0, Math.floor((phase + run[0] * pitch) / CELL));
        const y1 = Math.min(m.h - 1, Math.floor((phase + run[run.length - 1] * pitch) / CELL));
        for (let y = y0; y <= y1; y++) m.on[y * m.w + x] = 1;
      }
      i = j + 1;
    }
  }
  // 範囲の下の端に掛かる窓: 両脇に段の線が続いていれば、窓の下の端まで同じ範囲（窓の所だけ欠けないように）
  const lit = (u: number, z: number) => {
    const [x, y] = [Math.floor(u / CELL), Math.floor(z / CELL)];
    return x >= 0 && y >= 0 && x < m.w && y < m.h && !!m.on[y * m.w + x];
  };
  for (const w of windows) {
    const z = (w.z0 + w.z1) / 2;
    if (![w.u0 - 75, w.u1 + 75].every((u) => lit(u, z) || lit(u, w.z1 - 60))) continue;
    for (let y = Math.max(0, Math.floor(w.z0 / CELL)); y <= Math.min(m.h - 1, Math.floor(w.z1 / CELL)); y++) for (let x = Math.max(0, Math.floor(w.u0 / CELL) - 2); x <= Math.min(m.w - 1, Math.floor(w.u1 / CELL) + 2); x++) m.on[y * m.w + x] = 1;
  }
  const out: Omit<FacadeMark, 'mark'>[] = [];
  for (const b of m.blobs()) {
    if (b.length * CELL * CELL < 1e6) continue;
    const xs = b.map((c) => c % m.w);
    const [b0, b1] = [xs.reduce((p, x) => Math.min(p, x)) * CELL, (xs.reduce((p, x) => Math.max(p, x)) + 1) * CELL];
    // 段の線の上下には、もう 1 段分まで同じ仕上げが続く。見切りの線があれば、そこまで
    for (const r of rectsOf(m, b, pitch * 0.6)) {
      const ends = lines.filter((l) => Math.abs(l.z1 - l.z0) < 4 && Math.min(r.u1, l.u1) - Math.max(r.u0, l.u0) > (r.u1 - r.u0) * 0.6).map((l) => ({ z: (l.z0 + l.z1) / 2, edge: l.u0 < b0 - 300 || l.u1 > b1 + 300 }));
      // 最後の段の線が範囲の外まで伸びていれば、それは段ではなく屋根・笠木の線（そこで終わり）
      const stop = (z: number) => ends.some((l) => l.edge && Math.abs(l.z - z) <= 40);
      const below = ends.filter((l) => l.z < r.z0 - 30 && l.z > r.z0 - pitch - 30).map((l) => l.z);
      const above = ends.filter((l) => l.z > r.z1 + 30 && l.z < r.z1 + pitch + 30).map((l) => l.z);
      const z0 = stop(r.z0) ? r.z0 : below.length ? Math.min(...below) : r.z0 - pitch;
      const z1 = stop(r.z1) ? r.z1 : above.length ? Math.max(...above) : r.z1 + pitch;
      out.push({ ...r, z0, z1, pattern: 'courses' });
    }
  }
  return out;
}

/** 縦の細い四角が等しい間隔で並ぶ縦格子 */
export function latticeRuns(lines: Line[]): FacadeMarks['lattices'] {
  const vs = lines.filter((l) => Math.abs(l.u1 - l.u0) < 3 && Math.abs(l.z1 - l.z0) >= 1000).map((l) => ({ u: (l.u0 + l.u1) / 2, z0: Math.min(l.z0, l.z1), z1: Math.max(l.z0, l.z1) }));
  const caps = lines.filter((l) => Math.abs(l.z1 - l.z0) < 3 && l.u1 - l.u0 >= 15 && l.u1 - l.u0 <= 160);
  const out: FacadeMarks['lattices'] = [];
  const used = new Set<(typeof vs)[number]>();
  for (const v of vs) {
    if (used.has(v)) continue;
    const row = vs.filter((o) => !used.has(o) && Math.abs(o.z0 - v.z0) <= 15 && Math.abs(o.z1 - v.z1) <= 15).sort((a, b) => a.u - b.u);
    // 桟: 上が短い水平線で閉じた 2 本の縦線
    const slats: { u0: number; u1: number }[] = [];
    for (let i = 0; i + 1 < row.length; i++) {
      const [a, b] = [row[i], row[i + 1]];
      if (b.u - a.u < 15 || b.u - a.u > 160) continue;
      if (caps.some((c) => Math.abs(c.u0 - a.u) <= 5 && Math.abs(c.u1 - b.u) <= 5 && Math.abs(c.z0 - a.z1) <= 20)) slats.push({ u0: a.u, u1: b.u });
    }
    row.forEach((o) => used.add(o));
    if (slats.length < 6) continue;
    const c = slats.map((s) => (s.u0 + s.u1) / 2);
    const gaps = c.slice(1).map((x, i) => x - c[i]);
    const pitch = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
    if (pitch > 400 || gaps.filter((g) => Math.abs(g - pitch) <= Math.max(6, pitch * 0.1)).length < gaps.length * 0.8) continue;
    const slat = slats.map((s) => s.u1 - s.u0).sort((a, b) => a - b)[slats.length >> 1];
    if (slat > pitch * 0.85) continue;
    out.push({ u0: Math.round(slats[0].u0), u1: Math.round(slats[slats.length - 1].u1), z0: Math.round(v.z0), z1: Math.round(v.z1), count: Math.round((c[c.length - 1] - c[0]) / pitch) + 1, slat: Math.round(slat) });
  }
  return out;
}

const CIRCLED = /^[①-⑨]$/;

/** 図の中の範囲・縦格子・番号の引き出しを読む */
export function readFacadeMarks(page: PageVectors, v: ElevationView): FacadeMarks {
  const mm = v.mmPerPt;
  const U = (x: number) => (x - v.bx0) * mm;
  const Z = (y: number) => (v.glY - y) * mm;
  const width = (v.bx1 - v.bx0) * mm;
  // 別の面の図がすぐ上に並ぶことがあるので、屋根の線・窓の上 1.5m までを見る
  const top = Math.min(TOP, Math.max(2600, ...(v.roofLines ?? []).map((l) => Math.max(l.z0, l.z1)), ...(v.levelLines ?? []).map((l) => l.z0), ...v.windows.map((w) => w.z1 + 700)) + 300);
  const line = (s: RawSegment): Line => {
    const [a, b] = s.a.x <= s.b.x ? [s.a, s.b] : [s.b, s.a];
    return { u0: U(a.x), z0: Z(a.y), u1: U(b.x), z1: Z(b.y) };
  };
  const inside = (l: Line) => l.u0 > -80 && l.u1 < width + 80 && Math.min(l.z0, l.z1) > 60 && Math.max(l.z0, l.z1) < top;
  const all = page.segments.filter((s) => !s.dashed).map(line);
  const lines = all.filter(inside);
  if (lines.length > 60000) return { zones: [], lattices: [] };
  const lattices = latticeRuns(lines);
  const zones: FacadeMark[] = [...hatchRects(lines, width), ...courseRects(lines, width, v.windows)];
  // 番号の引き出し線: 番号のすぐ脇から出て、もう一方の端が範囲の中にある
  const marks = page.texts
    .filter((t) => CIRCLED.test(t.str.trim()))
    .map((t) => ({ s: t.str.trim(), u: U(t.cx), z: Z(t.cy), size: t.size * mm }))
    .filter((t) => t.u > -3000 && t.u < width + 3000 && t.z > 0 && t.z < top + 500);
  const holds = (z: FacadeMark, u: number, h: number) => u > z.u0 && u < z.u1 && h > z.z0 && h < z.z1;
  for (const t of marks) {
    const tips = all.filter((l) => Math.hypot(l.u1 - l.u0, l.z1 - l.z0) > 150).flatMap((l) => {
      const d0 = Math.hypot(l.u0 - t.u, l.z0 - t.z);
      const d1 = Math.hypot(l.u1 - t.u, l.z1 - t.z);
      if (Math.min(d0, d1) > t.size * 2.5) return [];
      return d0 < d1 ? [{ u: l.u1, z: l.z1 }] : [{ u: l.u0, z: l.z0 }];
    });
    for (const p of [...tips, { u: t.u, z: t.z }]) {
      const z = zones.find((q) => holds(q, p.u, p.z));
      if (!z) continue;
      z.mark = t.s;
      break;
    }
  }
  return { zones, lattices };
}

/** 面ごとに読んだ印（立面図の読み取りの直後に付ける） */
const marksOf = new WeakMap<ElevationView, FacadeMarks>();
export function attachFacadeMarks(pages: PageVectors[], views: ElevationView[]): void {
  if (off()) return;
  for (const v of views) {
    const page = pages.find((p) => p.pageIndex === v.pageIndex);
    if (page) marksOf.set(v, readFacadeMarks(page, v));
  }
}

const KIND: [FacadeZone['kind'], RegExp][] = [
  ['solido', /SOLIDO|ソリド|ストレート/i],
  ['tile', /タイル|石|レンガ|煉瓦/],
  ['wood', /杉|羽目板|木目|ウッド|板張/],
  ['metal', /ガルバ|ｶﾞﾙﾊﾞ|スパン|ｽﾊﾟﾝ|鋼板|アポロ|金属|角波/],
  ['plaster', /塗り?壁|左官|ジョリパット|ｼﾞｮﾘﾊﾟｯﾄ|吹付|リシン|そとん|Sto|SOi|塗装/i],
  ['siding', /サイディング|ｻｲﾃﾞｨﾝｸﾞ/],
];

/** 仕上表の「外壁④」の欄から素材の種類 */
export function kindOfText(text: string): FacadeZone['kind'] {
  return KIND.find(([, re]) => re.test(text))?.[0] ?? 'unknown';
}

const dot = (p: Vec2, q: Vec2) => p.x * q.x + p.y * q.y;

/** 平面図の面へ当てる。rows は外部仕上表（番号と材料） */
export function placeFacade(floorsIn: Floor[], placed: PlacedView[], rows: { part: string; text: string; color?: string }[] = []): FacadeReading | null {
  if (off() || !placed.length) return null;
  const floors = [...floorsIn].sort((a, b) => a.level - b.level);
  const zones: FacadeZone[] = [];
  const lattices: FacadeLattice[] = [];
  const share: { pattern: FacadeMark['pattern']; wall: number; zone: number }[] = [];
  for (const p of placed) {
    const marks = marksOf.get(p.v);
    if (!marks) continue;
    const { n, r } = AXES[p.axis];
    const lo = facadeExtent(floors, r)[0] + p.off;
    // その面を向く外壁（s: 右手の向き、z: 高さ）と、壁の端（範囲の端をそろえる先）
    const faces = floors.flatMap((f, i) =>
      f.walls
        .filter((w) => {
          const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
          return w.exterior && !w.arc && L > 300 && Math.abs(((w.b.x - w.a.x) * n.x + (w.b.y - w.a.y) * n.y) / L) < 0.05;
        })
        .map((w) => ({
          s0: Math.min(dot(w.a, r), dot(w.b, r)),
          s1: Math.max(dot(w.a, r), dot(w.b, r)),
          t: w.thickness / 2,
          z0: i === 0 ? 0 : f.elevation - 350,
          z1: floors[i + 1]?.elevation ?? f.elevation + f.height,
        })),
    );
    const topZ = Math.max(0, ...faces.map((w) => w.z1));
    const edges = [...new Set(faces.flatMap((w) => [w.s0 - w.t, w.s1 + w.t, w.s0 + w.t, w.s1 - w.t]))];
    const snap = (s: number) => edges.reduce((b, e) => (Math.abs(e - s) < Math.abs(b - s) ? e : b), Infinity);
    const onWall = (s: number, z: number) => faces.some((w) => s > w.s0 - w.t && s < w.s1 + w.t && z > w.z0 && z < w.z1);
    let wall = 0;
    const [sMin, sMax] = facadeExtent(floors, r);
    for (let s = sMin; s < sMax; s += 100) for (let z = 50; z < topZ; z += 100) if (onWall(s, z)) wall += 0.01;
    const zoneArea = { hatch: 0, courses: 0 };
    for (const m of marks.zones) {
      const near = (s: number) => (Math.abs(snap(s) - s) <= 90 ? snap(s) : s);
      const s0 = near(lo + m.u0);
      const s1 = near(lo + m.u1);
      // いちばん上の階の壁の天端・基礎の際まで来ている範囲は、端まで続く（妻の三角・壁の裾に筋が残らないように）
      const z0 = m.z0 < (floors[0]?.elevation ?? 600) + 150 ? 0 : m.z0;
      const z1 = m.z1 > topZ - 450 ? TOP : m.z1;
      let area = 0;
      let all = 0;
      for (let s = s0 + 25; s < s1; s += 50) for (let z = z0 + 25; z < Math.min(z1, topZ); z += 50) {
        all += 0.0025;
        if (onWall(s, z)) area += 0.0025;
      }
      // 壁に掛からない範囲（玄関の戸・車庫のシャッターの桟・庭の塀・屋根）は採らない
      if (area < 0.02 || area < all * 0.4) continue;
      zoneArea[m.pattern] += area;
      const row = m.mark ? rows.find((q) => q.part.startsWith('外壁') && q.part.endsWith(m.mark!)) : undefined;
      zones.push({ n, r, s0: Math.round(s0), s1: Math.round(s1), z0: Math.round(z0), z1: Math.round(z1), pattern: m.pattern, area: +area.toFixed(2), kind: row ? kindOfText(row.text) : 'unknown', ...(m.mark ? { mark: m.mark } : {}), ...(row ? { text: row.text.slice(0, 80) } : {}), ...(row?.color ? { color: row.color } : {}) });
    }
    for (const k of ['hatch', 'courses'] as const) share.push({ pattern: k, wall, zone: zoneArea[k] });
    for (const l of marks.lattices) {
      const s0 = lo + l.u0;
      const s1 = lo + l.u1;
      // 格子の立つ面: その範囲・その高さで、いちばん外に出ている壁・バルコニーの面
      let face = -Infinity;
      for (const f of floors) {
        if (f.elevation > l.z1 - 300 || f.elevation + f.height < l.z0 + 300) continue;
        for (const loop of f.outline)
          for (let i = 0; i < loop.length; i++) {
            const a = loop[i];
            const b = loop[(i + 1) % loop.length];
            const [e0, e1] = [Math.min(dot(a, r), dot(b, r)), Math.max(dot(a, r), dot(b, r))];
            if (Math.min(e1, s1) - Math.max(e0, s0) > (s1 - s0) * 0.3) face = Math.max(face, dot(a, n), dot(b, n));
          }
        for (const w of f.walls) {
          if (!w.exterior) continue;
          const [e0, e1] = [Math.min(dot(w.a, r), dot(w.b, r)), Math.max(dot(w.a, r), dot(w.b, r))];
          if (Math.min(e1, s1) - Math.max(e0, s0) > (s1 - s0) * 0.3) face = Math.max(face, dot(w.a, n) + w.thickness / 2, dot(w.b, n) + w.thickness / 2);
        }
      }
      lattices.push({ n, r, s0: Math.round(s0), s1: Math.round(s1), z0: l.z0, z1: l.z1, count: l.count, slat: l.slat, ...(Number.isFinite(face) ? { face: Math.round(face) } : {}) });
    }
  }
  // 家じゅうがその模様（全部の面の壁の 8 割以上）なら、それが外壁そのもの
  const wallAll = share.filter((s) => s.pattern === 'hatch').reduce((a, s) => a + s.wall, 0);
  const drop = (['hatch', 'courses'] as const).filter((k) => {
    const z = share.filter((s) => s.pattern === k).reduce((a, s) => a + s.zone, 0);
    return z < 0.4 || z > wallAll * 0.8;
  });
  // 同じ模様で番号の付いた範囲の材料が 1 つに決まっていれば、番号の無い範囲も同じ材料
  const kept = zones.filter((z) => !drop.includes(z.pattern));
  for (const k of ['hatch', 'courses'] as const) {
    const named = kept.filter((z) => z.pattern === k && z.text);
    if (!named.length || new Set(named.map((z) => z.text)).size !== 1) continue;
    for (const z of kept) if (z.pattern === k && !z.text) Object.assign(z, { kind: named[0].kind, text: named[0].text, ...(named[0].color ? { color: named[0].color } : {}) });
  }
  return kept.length || lattices.length ? { zones: kept, lattices } : null;
}

/**
 * 平面図で桟を読んだ縦格子（exterior.lattices）に、立面図の同じ格子の高さを付ける。
 * 使った立面図の格子は、二重に立てないように外す
 */
export function heightsFromElevation(floors: Floor[], facade: FacadeReading | null): number {
  if (!facade) return 0;
  let n = 0;
  for (const f of floors)
    for (const l of f.exterior?.lattices ?? []) {
      const hit = facade.lattices.filter((q) => {
        const [a, b] = [dot(l.a, q.r), dot(l.b, q.r)];
        const [s0, s1] = [Math.min(a, b), Math.max(a, b)];
        const lap = Math.min(s1, q.s1) - Math.max(s0, q.s0);
        // 玄関の柱・戸で途切れて、一部だけ見えていることもある
        return s1 - s0 > 500 && (lap > (s1 - s0) * 0.6 || lap > (q.s1 - q.s0) * 0.8);
      });
      if (!hit.length) continue;
      l.top = Math.max(...hit.map((q) => q.z1));
      facade.lattices = facade.lattices.filter((q) => !hit.includes(q));
      n++;
    }
  return n;
}

/** 読んだことの説明（読み取りの報告） */
export function facadeNotes(r: FacadeReading): string[] {
  const out: string[] = [];
  if (r.zones.length) {
    const area = r.zones.reduce((s, z) => s + z.area, 0);
    const named = [...new Set(r.zones.filter((z) => z.text).map((z) => `${z.mark ?? ''}${z.text!.slice(0, 24)}`))];
    out.push(`立面図の${r.zones.some((z) => z.pattern === 'hatch') ? '斜線・点々' : '横張りの線'}から、外壁の仕上げが違う範囲を読みました（約 ${area.toFixed(1)}㎡${named.length ? `・${named.join('／')}` : '・素材の名前は図面に無いので「要確認」'}）`);
  }
  if (r.lattices.length) out.push(`立面図の縦格子 ${r.lattices.length} か所を立てました（奥行は図面に無いので推定）`);
  return out;
}
