/**
 * 壁の検出
 *
 * 平面図の壁は「一定間隔(壁厚)で平行に並ぶ2本の線」または「塗りつぶし多角形の対辺」として描かれる。
 * 1. 線分を角度でグループ化し、各線を (法線方向オフセット, 軸方向区間) で表現
 * 2. 近接する平行線ペアの間隔ヒストグラムから「壁厚」のピークを求める
 * 3. ピークに合致するペアを壁片とし、間に別の平行線がある部分は窓・引戸の記号とみなす
 * 4. 同一軸上の壁片を結合し、残った隙間を開口部候補とする
 * 5. 壁端部を直交壁へ延長して接合
 */
import { readingOn } from './readingSwitches';
import { doorTicks } from './tickLeaves';
import { joinMullioned } from './mullionJoin';
import { placeOutsetDoors } from './outsetDoors';
import { trimGapToLines } from './thinLines';
import type { Vec2 } from '../core/types';
import { detectPassMarks, marksCrossing } from './passMarks';
import { mergeIntervals, subtractIntervals, intervalsLength, pointInPolygon } from '../core/geometry';

export interface Seg {
  a: Vec2;
  b: Vec2;
  width: number;
  dashed: boolean;
  source: 'stroke' | 'fill';
  /** 塗りの輪郭（source = 'fill'）のときの塗りの色 */
  color?: string;
}

export interface Arc {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
  /** 線幅（分かる場合） */
  width?: number;
  /** 短い直線の連なり（折れ線）から復元した円弧 */
  poly?: boolean;
  /** 開いた板の戸先の側の端（破線で描いた開き戸: dashedSwings.ts） */
  tip?: Vec2;
}

/** 角度グループ内での線（オフセット・区間表現） */
interface Line {
  o: number;
  t0: number;
  t1: number;
  heavy: boolean;
  eligible: boolean;
  width: number;
  fill: boolean;
}

export interface AngleGroup {
  theta: number;
  u: Vec2;
  n: Vec2;
}

export interface WallPiece {
  g: number; // angle group index
  o: number; // centerline offset
  d: number; // thickness
  t0: number;
  t1: number;
}

export interface Infill {
  g: number;
  o: number;
  d: number;
  t0: number;
  t1: number;
  lines: number;
}

export interface DetectedOpening {
  g: number;
  o: number;
  d: number;
  t0: number;
  t1: number;
  kind: 'window' | 'sliding' | 'door' | 'open';
  /** 開き戸: ヒンジ側 (t0 側なら true) */
  hingeAtStart?: boolean;
  /** 開き戸: 開く方向 (法線 n の符号) */
  swingSign?: 1 | -1;
  /** 引込み戸（片引き戸）: 戸袋（開けた戸が収まる壁）が t1 側なら +1、t0 側なら -1 */
  pocketSide?: 1 | -1;
  confidence: number;
  /** 枠つきのガラスの記号から足した開口（framedPanes.ts） */
  framed?: boolean;
  /** 壁の端の隙間の「窓」を、線の通る範囲に縮めたもの（両側が同じ部屋なら、あとで壁ごと外す: thinLines.ts の trimmedSpansInOneRoom） */
  trimmed?: boolean;
  /** 縮めた長さ [t0 の側, t1 の側]（trimmed のときだけ。縮めると床が吹抜の区画に入るなら戻す: thinLines.ts の restoreTrimmedIntoVoid） */
  cutBack?: [number, number];
  /**
   * 窓・引戸の記号の開口: 開口の区間の中（壁の両面より内側）を通る平行線の位置の数。
   * 0 = 建具の線が無い（白抜きだけ = 建具なしの開口）、1 = 芯に 1 本（FIX）、2 = 引違い、3 以上 = 格子の入った建具など
   */
  inner?: number;
  /** inner のうち、開口の内に収まる線（両端が開口の端から 150mm 以内）の位置の数。0 = サッシ・戸の線が無い */
  sash?: number;
  /**
   * 窓・引戸の記号の開口: 開口の端（どちらか）に、壁の色の塗りが接している = 塗りの壁に開けた開口。
   * 塗りの無い壁（白い「アート壁」など）の横の線を窓と読んだものは false
   */
  filledEnd?: boolean;
  /** 外壁の外側に重ねて描いた帯（ふかし）に描かれていた開口を、通り芯の壁へ移したもの */
  skin?: boolean;
}

/** 引込み戸の戸袋（白抜きの溝・戸の隠れ線の点線で分かる、開口ではなく壁のままにする区間） */
interface Pocket {
  g: number;
  o: number;
  t0: number;
  t1: number;
  /** 戸の通る溝が壁芯のどちら側か（法線 n の符号。0 = 芯上） */
  sSign: number;
}

/**
 * 白抜き（マスク）の多角形を壁の軸に沿って区切り、区間ごとに「壁厚のうち白く抜けている割合」を返す。
 * ARCHITREND の引込み戸（片引き戸）は、壁の塗りの上に「開口部は全幅・戸袋は半幅（戸の通る溝）」の
 * L 字／T 字の白抜きを重ねて描くので、全幅の区間が開口、半幅の区間が戸袋（壁のまま）になる。
 * 事例01: トイレの戸（開口 840 + 戸袋 800）が 1,626 の引違い戸として読まれ、洗面の戸も戸袋ごと 1,528 になっていた
 */
function maskSpans(poly: Vec2[], grp: AngleGroup, o: number, d: number): { t0: number; t1: number; cover: number; sSign: number }[] {
  const ts = poly.map((q) => q.x * grp.u.x + q.y * grp.u.y);
  const ss = poly.map((q) => q.x * grp.n.x + q.y * grp.n.y - o);
  // 壁の帯から大きくはみ出す白抜き（部屋の塗り・表の枠）は対象外
  // ただし、片側にだけ 200mm まではみ出す白抜きは、外へ枠の出る窓（シャッター・面格子・窓台の付く窓）のことがある → 下で形を確かめる
  const sLo = -d / 2 - Math.min(...ss);
  const sHi = Math.max(...ss) - d / 2;
  const framed = Math.max(sLo, sHi) > 30;
  if (framed && (Math.min(sLo, sHi) > 30 || Math.max(sLo, sHi) > 200 || (globalThis as { __NO_FRAMED_MASK?: boolean }).__NO_FRAMED_MASK)) return [];
  const brk = [...new Set(ts.map((t) => Math.round(t)))].sort((a, b) => a - b);
  const out: { t0: number; t1: number; cover: number; sSign: number }[] = [];
  const N = 9;
  const cls = (c: number) => (c >= 0.75 ? 2 : c >= 0.25 ? 1 : 0);
  for (let i = 0; i + 1 < brk.length; i++) {
    const ta = brk[i];
    const tb = brk[i + 1];
    if (tb - ta < 8) continue;
    const tm = (ta + tb) / 2;
    let inside = 0;
    let sSum = 0;
    for (let k = 0; k < N; k++) {
      const s = -d / 2 + (d * (k + 0.5)) / N;
      const P = { x: grp.u.x * tm + grp.n.x * (o + s), y: grp.u.y * tm + grp.n.y * (o + s) };
      if (pointInPolygon(P, poly)) {
        inside++;
        sSum += s;
      }
    }
    const cover = inside / N;
    const sSign = inside ? Math.sign(Math.round(sSum / inside)) : 0;
    const last = out[out.length - 1];
    if (last && last.t1 >= ta - 1 && cls(last.cover) === cls(cover) && last.sSign === sSign) {
      last.t1 = tb;
      last.cover = Math.max(last.cover, cover);
    } else out.push({ t0: ta, t1: tb, cover, sSign });
  }
  if (framed) {
    // 枠の出る窓: はみ出した部分（枠）が、壁厚の全幅で抜けている区間（開口）の内に収まる。
    // 壁の脇に描いた戸（アウトセットの引戸）は、戸の板が通り口より長く伸びるので当たらない（通り口の印で読む。今までどおり）
    const ext = Math.max(...ts) - Math.min(...ts);
    const fullLen = out.filter((sp) => sp.cover >= 0.75).reduce((s0, sp) => s0 + (sp.t1 - sp.t0), 0);
    if (fullLen < ext * 0.9) return [];
  }
  return out;
}

/**
 * 同じ位置に並ぶ短い線の列（点線を短い線分で描いたもの）。壁の帯の中にあれば、引込み戸の「開けたときの戸の位置」の隠れ線＝戸袋。
 * 3 本以上、1 本 90mm 以下、間隔 90mm 以下の並びを 1 つの区間にまとめる
 */
export function dashTrains(ls: readonly { o: number; t0: number; t1: number; fill?: boolean }[]): { o: number; t0: number; t1: number }[] {
  const out: { o: number; t0: number; t1: number }[] = [];
  const short = ls.filter((l) => !l.fill && l.t1 - l.t0 <= 90).sort((a, b) => a.o - b.o || a.t0 - b.t0);
  let i = 0;
  while (i < short.length) {
    let j = i;
    const chain = [short[i]];
    while (j + 1 < short.length && Math.abs(short[j + 1].o - short[i].o) < 1.5 && short[j + 1].t0 - chain[chain.length - 1].t1 <= 90) {
      j++;
      if (short[j].t0 >= chain[chain.length - 1].t1 - 2) chain.push(short[j]);
    }
    if (chain.length >= 3) out.push({ o: short[i].o, t0: chain[0].t0, t1: chain[chain.length - 1].t1 });
    i = j + 1;
  }
  return out;
}

export interface WallDetection {
  groups: AngleGroup[];
  pieces: WallPiece[];
  openings: DetectedOpening[];
  thicknessPeaks: number[];
  heavyThreshold: number | null;
  /** 太線のうち壁の両面として使われた長さの割合（線の太さで壁を選ぶのが妥当かの指標） */
  heavyPairedFrac: number;
  /**
   * 開口を白抜きで描く図面（壁の塗りの上に白い長方形を重ねて窓・戸を描く）。
   * 壁の塗りが続いていて白抜きの無い所に、窓・戸は無い（窓の無い部屋は、読み落としではなく図面どおり）
   */
  maskStyle?: boolean;
  /** maskStyle の図面で、壁の上の白抜きなのに開口として読めなかった所（白抜きの中心）。この近くでは「窓・戸は無い」と言い切れない */
  maskMissed?: Vec2[];
  /** 外壁の外側に重ねて描いた帯（ふかし）。壁にはしていない（芯の両端と厚み）。この帯の塗り・白抜きは壁として塗らない */
  skinBands?: { a: Vec2; b: Vec2; d: number }[];
}

export interface WallDetectOptions {
  minThickness: number;
  maxThickness: number;
  minSegment: number;
  /** 線の太さを使わない（詳細図など、壁の面が細線で描かれた図面） */
  ignoreWidth: boolean;
  /**
   * 平面詳細図モード: 壁が「何本もの細い平行線の帯」（壁面・下地・仕上の線が 100〜200mm の幅に並ぶ）で描かれ、
   * 柱は塗りの正方形になっている図面。帯を壁片として拾う
   */
  bands: boolean;
  /**
   * 壁ではないと分かっている塗りの色（部屋の色・階段の段の色・造作の色）。その輪郭は壁面の候補にしない
   * （窓・引戸の記号の「間の線」としては使う）。壁を灰色の塗りで描く図面で、壁の両側に階段の色の帯が並ぶと、
   * 本物の壁の線の組が「帯に挟まれた入れ子」として捨てられていた（事例06 2 階）
   */
  softFillColors?: Set<string>;
  /** 壁は塗りの帯だけ（線の組を壁の候補にしない）。帯の厚みの一覧 */
  fillWalls?: number[];
  /** 骨組みの間に、閉まった引戸の板が描かれていた間口（framingWalls.ts）。線の数・太さで決め直さず、引戸とする */
  panels?: { a: Vec2; b: Vec2 }[];
  /** 柱の列から外れて付くサッシを、柱の芯の上へ寄せた間口（framingWalls.ts・outsetSash.ts）。両脇は柱・枠なので、壁片が読めなくても窓とする */
  sashes?: { a: Vec2; b: Vec2; depth: number }[];
  /** 手描き風の線をまっすぐに戻したページ（desketch.ts）。壁の面の線が 1〜2cm ずつずれて残る */
  wavy?: boolean;
  /** 濃い色で塗りつぶした帯か（solidBands.ts）。そうなら、図面に多い厚みでなくても壁片にする */
  solidBand?: (at: (t: number, s: number) => Vec2, t0: number, t1: number, d: number) => boolean;
}

export const DEFAULTS: WallDetectOptions = { minThickness: 45, maxThickness: 420, minSegment: 40, ignoreWidth: false, bands: false };

/**
 * 平面詳細図の壁: 同じ向きの細線が 35mm 以内の間隔で 3 本以上並び、全体の幅が 80〜220mm の帯。
 * 帯の中心を壁芯、幅を壁厚にして、2 本以上の線が重なる区間を壁片にする
 */
function bandPieces(lines: Line[][]): WallPiece[] {
  const out: WallPiece[] = [];
  lines.forEach((all, g) => {
    const ls = all.filter((l) => !l.fill && l.t1 - l.t0 >= 150).sort((a, b) => a.o - b.o);
    const parent = ls.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < ls.length; i++) {
      for (let j = i + 1; j < ls.length && ls[j].o - ls[i].o <= 35; j++) {
        if (Math.min(ls[i].t1, ls[j].t1) - Math.max(ls[i].t0, ls[j].t0) >= 150) {
          const a = find(i);
          const b = find(j);
          if (a !== b) parent[a] = b;
        }
      }
    }
    const groups = new Map<number, Line[]>();
    ls.forEach((l, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(l);
    });
    for (const band of groups.values()) {
      if (band.length < 2) continue;
      const oMin = Math.min(...band.map((l) => l.o));
      const oMax = Math.max(...band.map((l) => l.o));
      const d = oMax - oMin;
      if (d < 80 || d > 220) continue;
      // 2 本だけの帯は 60cm 以上の長さがあるものだけ（サッシ・棚の線を壁にしない）
      const span = Math.max(...band.map((l) => l.t1)) - Math.min(...band.map((l) => l.t0));
      if (band.length === 2 && span < 600) continue;
      // 2 本以上の線が重なる区間
      const ev: [number, number][] = [];
      for (const l of band) ev.push([l.t0, 1], [l.t1, -1]);
      ev.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      let depth = 0;
      let start = 0;
      for (const [t, dd] of ev) {
        const before = depth;
        depth += dd;
        if (before < 2 && depth >= 2) start = t;
        else if (before >= 2 && depth < 2 && t - start >= 100) out.push({ g, o: (oMin + oMax) / 2, d, t0: start, t1: t });
      }
    }
  });
  return out;
}

function angleOf(s: Seg): number {
  let th = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
  if (th < 0) th += Math.PI;
  if (th >= Math.PI) th -= Math.PI;
  return th;
}

function segLen(s: Seg) {
  return Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
}

/** 線幅の2クラス分割（重み付き大津法） */
export function heavyWidthThreshold(segs: Seg[]): number | null {
  const strokes = segs.filter((s) => s.source === 'stroke' && s.width > 0);
  if (strokes.length < 10) return null;
  const byW = new Map<number, number>();
  for (const s of strokes) {
    const w = Math.round(s.width * 1000) / 1000;
    byW.set(w, (byW.get(w) ?? 0) + segLen(s));
  }
  const ws = [...byW.entries()].sort((a, b) => a[0] - b[0]);
  if (ws.length < 2) return null;
  const total = ws.reduce((s, [, l]) => s + l, 0);
  let best = -1;
  let bestT: number | null = null;
  for (let i = 1; i < ws.length; i++) {
    const lo = ws.slice(0, i);
    const hi = ws.slice(i);
    const wl = lo.reduce((s, [, l]) => s + l, 0);
    const wh = total - wl;
    if (wl / total < 0.05 || wh / total < 0.08) continue;
    const ml = lo.reduce((s, [w, l]) => s + w * l, 0) / wl;
    const mh = hi.reduce((s, [w, l]) => s + w * l, 0) / wh;
    if (mh / ml < 1.6) continue;
    const between = wl * wh * (mh - ml) * (mh - ml);
    if (between > best) {
      best = between;
      bestT = (ws[i - 1][0] + ws[i][0]) / 2;
    }
  }
  return bestT;
}

export function findAngleGroups(segs: Seg[], minFrac = 0.02): AngleGroup[] {
  const bins = new Float64Array(360); // 0.5度刻み
  let total = 0;
  for (const s of segs) {
    const L = segLen(s);
    const b = Math.floor((angleOf(s) / Math.PI) * 360) % 360;
    bins[b] += L;
    total += L;
  }
  const smooth = new Float64Array(360);
  for (let i = 0; i < 360; i++) {
    smooth[i] = bins[(i + 359) % 360] + bins[i] + bins[(i + 1) % 360];
  }
  const groups: AngleGroup[] = [];
  const used = new Uint8Array(360);
  const order = [...smooth.keys()].sort((a, b) => smooth[b] - smooth[a]);
  for (const i of order) {
    if (smooth[i] <= 0 || smooth[i] < total * minFrac || used[i]) continue;
    // 周辺を使用済みに
    for (let k = -4; k <= 4; k++) used[(i + k + 360) % 360] = 1;
    // 重心角度
    let sw = 0;
    let sa = 0;
    for (let k = -2; k <= 2; k++) {
      const j = (i + k + 360) % 360;
      let a = (j + 0.5) / 2; // 度
      if (i + k < 0) a -= 180;
      if (i + k >= 360) a += 180;
      sw += bins[j];
      sa += bins[j] * a;
    }
    let deg = sa / sw;
    // 0/90 度付近は正確に合わせる（CAD 図面は通常軸平行）
    for (const snap of [0, 90, 180]) if (Math.abs(deg - snap) < 0.6) deg = snap % 180;
    if (deg < 0) deg += 180;
    const th = (deg * Math.PI) / 180;
    groups.push({ theta: th, u: { x: Math.cos(th), y: Math.sin(th) }, n: { x: -Math.sin(th), y: Math.cos(th) } });
  }
  return groups;
}

/**
 * 斜めの壁の向きを、壁の線そのものの角度に合わせ直す（その場で書き換える）。
 *
 * 向きの集まりは 0.5° 刻みの升の重心で決めるので、本当の角度と 0.3〜0.6° ずれることがある（近い角度の敷地の線が混ざるともっと引っぱられる）。
 * すると 8m の壁の端で 8cm ずれ、壁の面の線も傾いて見えて、塗りの続いた壁の途中が「窓」になる。
 * 壁の色の塗りの輪郭・壁の太さの線（どちらも無ければ全部の線）だけで、いちばん長く集まる角度（0.05° 刻み）を探して合わせる。
 * 敷地の境界の一点鎖線は短い線がたくさん並ぶので、長い線ほど重く（長さの 2 乗で）数える。
 * 縦横の壁（1° まで）は触らない。globalThis.__NO_SKEW_REFINE = true で元の動き
 */
export function refineSkewedGroups(groups: AngleGroup[], segs: Seg[], isWallLine: (s: Seg) => boolean) {
  if ((globalThis as { __NO_SKEW_REFINE?: boolean }).__NO_SKEW_REFINE) return;
  const RAD = Math.PI / 180;
  const signed = (a: number, b: number) => {
    let d = (a - b) % Math.PI;
    if (d > Math.PI / 2) d -= Math.PI;
    if (d < -Math.PI / 2) d += Math.PI;
    return d;
  };
  for (const g of groups) {
    if (!isSkewed(g.theta)) continue;
    // 短い線は端点の丸めで角度が揺れるので見ない
    const near = segs.filter((s) => segLen(s) >= 400).map((s) => ({ s, d: signed(angleOf(s), g.theta), L: segLen(s) })).filter((x) => Math.abs(x.d) <= 1.2 * RAD);
    const walls = near.filter((x) => isWallLine(x.s));
    const use = walls.reduce((n, x) => n + x.L, 0) >= 1000 ? walls : near;
    if (!use.length) continue;
    let best = 0;
    let at = 0;
    for (const c of use) {
      const w = use.reduce((n, x) => n + (Math.abs(x.d - c.d) <= 0.1 * RAD ? x.L * x.L : 0), 0);
      if (w > best + 1) {
        best = w;
        at = c.d;
      }
    }
    const core = use.filter((x) => Math.abs(x.d - at) <= 0.1 * RAD);
    const d = core.reduce((n, x) => n + x.d * x.L, 0) / core.reduce((n, x) => n + x.L, 0);
    if (Math.abs(d) < 0.01 * RAD) continue;
    const th = (((g.theta + d) % Math.PI) + Math.PI) % Math.PI;
    Object.assign(g, { theta: th, u: { x: Math.cos(th), y: Math.sin(th) }, n: { x: -Math.sin(th), y: Math.cos(th) } });
  }
}

function angleDiff(a: number, b: number) {
  let d = Math.abs(a - b) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return d;
}

function assignGroup(s: Seg, groups: AngleGroup[], tolRad: number): number {
  const th = angleOf(s);
  let best = -1;
  let bd = tolRad;
  groups.forEach((g, i) => {
    const d = angleDiff(th, g.theta);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

/** 紙の縦横から 1° 以上ずれた向きか */
function isSkewed(theta: number): boolean {
  const q = Math.PI / 2;
  const r = ((theta % q) + q) % q;
  return Math.min(r, q - r) > Math.PI / 180;
}

/** 同一直線上で重なる線を統合 */
function mergeCollinear(lines: Line[]): Line[] {
  lines.sort((a, b) => a.o - b.o || a.t0 - b.t0);
  const out: Line[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    const cluster: Line[] = [];
    while (j < lines.length && lines[j].o - lines[i].o < 1.5) cluster.push(lines[j++]);
    const o = cluster.reduce((s, l) => s + l.o * (l.t1 - l.t0), 0) / Math.max(1e-9, cluster.reduce((s, l) => s + (l.t1 - l.t0), 0));
    cluster.sort((a, b) => a.t0 - b.t0);
    let cur: Line | null = null;
    for (const l of cluster) {
      if (cur && l.t0 <= cur.t1 + 2) {
        cur.t1 = Math.max(cur.t1, l.t1);
        cur.heavy ||= l.heavy;
        cur.eligible ||= l.eligible;
        cur.fill ||= l.fill;
        cur.width = Math.max(cur.width, l.width);
      } else {
        if (cur) out.push(cur);
        cur = { ...l, o };
      }
    }
    if (cur) out.push(cur);
    i = j;
  }
  return out;
}

/** 壁厚のヒストグラムから、厚さの山を拾う（テストから使うため公開） */
export function thicknessPeaks(hist: Float64Array, binSize: number, minT: number): number[] {
  const n = hist.length;
  const sm = new Float64Array(n);
  const k = [1, 2, 3, 2, 1];
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -2; j <= 2; j++) {
      const idx = i + j;
      if (idx >= 0 && idx < n) s += hist[idx] * k[j + 2];
    }
    sm[i] = s;
  }
  let max = 0;
  for (const x of sm) max = Math.max(max, x);
  const peaks: number[] = [];
  const power = new Map<number, number>();
  for (let i = 1; i < n - 1; i++) {
    if (sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && sm[i] >= max * 0.2) {
      // 局所重心
      let sw = 0;
      let sx = 0;
      for (let j = -2; j <= 2; j++) {
        const idx = i + j;
        if (idx >= 0 && idx < n) {
          sw += hist[idx];
          sx += hist[idx] * (minT + (idx + 0.5) * binSize);
        }
      }
      const at = sw > 0 ? sx / sw : minT + (i + 0.5) * binSize;
      peaks.push(at);
      power.set(at, sm[i]);
    }
  }
  // 近接ピークの統合
  peaks.sort((a, b) => a - b);
  const merged: number[] = [];
  for (const p of peaks) {
    // 近い山は 1 つにまとめる。ただし後ろの山のほうが高い（= 壁の線がいちばん多い厚さ）ときは、落とさずに残す。
    // 内壁 130・外壁 148 の図面で外壁の山が消え、外壁がどこも読めなかった。切り替え: globalThis.__NO_PEAK_KEEP
    if (merged.length && p - merged[merged.length - 1] < 18 && ((globalThis as { __NO_PEAK_KEEP?: boolean }).__NO_PEAK_KEEP || (power.get(p) ?? 0) <= (power.get(merged[merged.length - 1]) ?? 0))) continue;
    merged.push(p);
  }
  return merged;
}

/**
 * 同じ壁の同じ所に二重に読めた窓の候補のうち、落とすもの。同じ向き（g）で芯のずれが 60mm 以内の候補どうしだけを見る。
 * ① 範囲がほぼ同じ（重なりが長い方の 9 割以上）: 同じ開口を、壁の帯のとなりの軸でも読んだもの（端部の infill の窓が、となりの軸の窓と
 *    同じ所に出る など）。確信度の低い方（同じなら後に読めた方）を落とす。
 * ② 片引戸の戸袋: 壁の間の線で確かめた開口（確信度 0.85 以上）と片方の端がそろい、そこから戸 1 枚分（0.7〜1.4 倍）だけ長い、
 *    確信度の低い候補は「開口＋戸袋（壁が半分の厚さになる所）」を半分ずれた軸で読んだもの。長い方を落とす。
 * 広い開口の中の小さい候補（どちらが本物か決められない）や、戸と窓の重なり（別の処理が決める）は触らない
 */
export function duplicateWindowCandidates(openings: DetectedOpening[]): Set<DetectedOpening> {
  const drop = new Set<DetectedOpening>();
  for (let i = 0; i < openings.length; i++)
    for (let j = i + 1; j < openings.length; j++) {
      const a = openings[i];
      const b = openings[j];
      if (drop.has(a) || drop.has(b) || a.kind !== 'window' || b.kind !== 'window' || a.g !== b.g || Math.abs(a.o - b.o) > 60) continue;
      const ov = Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0);
      const wa = a.t1 - a.t0;
      const wb = b.t1 - b.t0;
      if (ov >= Math.max(wa, wb) * 0.9) {
        drop.add(b.confidence > a.confidence ? a : b);
        continue;
      }
      const [short, long] = wa <= wb ? [a, b] : [b, a];
      const ws = Math.min(wa, wb);
      const extra = Math.max(wa, wb) - ws;
      const sameEnd = Math.abs(short.t0 - long.t0) <= 60 || Math.abs(short.t1 - long.t1) <= 60;
      if (ov >= ws * 0.9 && sameEnd && short.confidence >= 0.85 && long.confidence < short.confidence && extra >= ws * 0.7 && extra <= ws * 1.4) drop.add(long);
    }
  return drop;
}

export function detectWalls(allSegs: Seg[], arcs: Arc[], opts: Partial<WallDetectOptions> = {}, masks: Vec2[][] = []): WallDetection {
  const O = { ...DEFAULTS, ...opts };
  const segs = allSegs.filter((s) => !s.dashed && segLen(s) >= O.minSegment);
  const heavyT = O.ignoreWidth ? null : heavyWidthThreshold(segs);
  // 曲線の壁（玄関の角のR など）は弦の直線壁に置き換えて拾う
  const curved = curvedWallChords(arcs, segs, heavyT, O);
  const chords = curved.segs;
  segs.push(...chords);
  // 曲線壁に使った円弧はドア記号の候補から外す
  arcs = arcs.filter((a) => !curved.used.has(a));
  const groups = findAngleGroups(segs);
  for (const g of findAngleGroups(chords, 0)) {
    if (groups.every((q) => angleDiff(q.theta, g.theta) > (0.8 * Math.PI) / 180)) groups.push(g);
  }
  // 壁が塗りつぶしで描かれている場合、塗りの輪郭の角度からも壁の向きを拾う（斜めの壁は全体の線に占める割合が小さい）
  const fillSegs = segs.filter((s) => s.source === 'fill');
  if (fillSegs.length > 40) {
    for (const g of findAngleGroups(fillSegs, 0.006)) {
      if (groups.every((q) => angleDiff(q.theta, g.theta) > (0.8 * Math.PI) / 180)) groups.push(g);
    }
  }

  // 手描き風の図面: 斜めの壁は、床の目地・方眼・図面枠の線に埋もれて向きが拾えない。壁の太さの線だけで数え直す
  if (O.wavy && heavyT != null) {
    for (const g of findAngleGroups(segs.filter((s) => s.source !== 'fill' && s.width >= heavyT && segLen(s) >= 300), 0.006)) {
      if (groups.every((q) => angleDiff(q.theta, g.theta) > (3 * Math.PI) / 180)) groups.push(g);
    }
  }

  refineSkewedGroups(groups, segs, (s) => (s.source === 'fill' ? !(s.color && O.softFillColors?.has(s.color)) : heavyT != null && s.width >= heavyT));

  // グループごとの線
  const groupLines: Line[][] = groups.map(() => []);
  /** 塗りの輪郭の線を、塗りの色ごとに（軸の向きごと）。壁の色の塗りだけを見分けるため */
  const fillByColor: Map<string, Line[]>[] = groups.map(() => new Map<string, Line[]>());
  for (const s of segs) {
    // 手描き風の斜めの壁は、まっすぐに戻しても 1 本ごとに 1〜3° ずれる（縦横は desketch.ts でそろえてある）
    const gi = assignGroup(s, groups, ((O.wavy && segLen(s) < 2500 ? 3.2 : 1.2) * Math.PI) / 180);
    if (gi < 0) continue;
    const g = groups[gi];
    const ta = s.a.x * g.u.x + s.a.y * g.u.y;
    const tb = s.b.x * g.u.x + s.b.y * g.u.y;
    const o = ((s.a.x + s.b.x) / 2) * g.n.x + ((s.a.y + s.b.y) / 2) * g.n.y;
    // 壁ではない色の塗りの輪郭は、壁面の候補にも「壁の塗りが続いている所」にも数えない
    const soft = s.source === 'fill' && !!s.color && !!O.softFillColors?.has(s.color);
    const isFill = s.source === 'fill' && !soft;
    const heavy = !soft && (isFill || heavyT == null || s.width >= heavyT);
    groupLines[gi].push({ o, t0: Math.min(ta, tb), t1: Math.max(ta, tb), heavy, eligible: heavy, width: s.width, fill: isFill });
    if (isFill && s.color) {
      const m = fillByColor[gi];
      (m.get(s.color) ?? m.set(s.color, []).get(s.color)!).push({ o, t0: Math.min(ta, tb), t1: Math.max(ta, tb), heavy, eligible: heavy, width: s.width, fill: true });
    }
  }
  // 塗りの輪郭だけの線（壁の塗りが続いている所を知るため。mergeCollinear は配列を並べ替えるので写しで）
  const fillLines = groupLines.map((ls) => mergeCollinear(ls.filter((l) => l.fill).map((l) => ({ ...l }))));
  /** 軸 g の位置 o（±6mm）で、区間 [t0,t1] のうち壁の塗りの輪郭が通っている長さ */
  const fillCover = (g: number, o: number, t0: number, t1: number) =>
    intervalsLength(
      mergeIntervals(
        fillLines[g]
          .filter((l) => Math.abs(l.o - o) <= 6)
          .map((l) => [Math.max(t0, l.t0), Math.min(t1, l.t1)] as [number, number])
          .filter(([a, b]) => b > a),
        20,
      ),
    );
  // 壁の色の塗り: 壁厚の間隔（60〜300mm）で向かい合う 40cm 以上の辺の長さが最も長い色（同じくらい長い色があればそれも）。
  // 階段の段・手すり壁の色の塗りは、輪郭が壁の面に重なっていても「壁の塗り」ではない
  // （段の色の帯が向かい合う長さは、多い図面で壁の 65%: 事例06。割合の低い線引きでは分けられない）
  const wallFillLines: Line[][] = groups.map(() => []);
  {
    const merged = fillByColor.map((m) => new Map([...m].map(([c, ls]) => [c, mergeCollinear(ls)] as const)));
    const pairLen = new Map<string, number>();
    for (const m of merged)
      for (const [c, ls] of m) {
        const fl = ls.filter((l) => l.t1 - l.t0 >= 400);
        let sum = 0;
        for (let i = 0; i < fl.length; i++)
          for (let j = i + 1; j < fl.length; j++) {
            const d = fl[j].o - fl[i].o;
            if (d > 300) break;
            if (d < 60) continue;
            sum += Math.max(0, Math.min(fl[i].t1, fl[j].t1) - Math.max(fl[i].t0, fl[j].t0));
          }
        pairLen.set(c, (pairLen.get(c) ?? 0) + sum);
      }
    const top = Math.max(0, ...pairLen.values());
    if (top > 0) merged.forEach((m, g) => { for (const [c, ls] of m) if ((pairLen.get(c) ?? 0) >= top * 0.8) wallFillLines[g].push(...ls); });
  }
  // 床の塗り（壁の色でない塗り）の縁: 1m 以上の辺。壁の芯まで床の色を塗る図面では、壁の中を床の塗りの縁が通る。
  // それは窓・引戸の線ではない（車庫と玄関の間の壁 5.9m が、床の縁と見切り線の 2 本で「広すぎる窓」になって消えていた）。
  // 切り替え: globalThis.__NO_FLOOR_EDGE
  const floorEdges: Line[][] = groups.map((_, g) => {
    if ((globalThis as { __NO_FLOOR_EDGE?: boolean }).__NO_FLOOR_EDGE || !wallFillLines.some((ls) => ls.length)) return [];
    const wall = new Set(wallFillLines[g]);
    return [...fillByColor[g].values()].flatMap((ls) => mergeCollinear(ls.map((l) => ({ ...l })))).filter((l) => l.t1 - l.t0 >= 1000 && ![...wall].some((w) => Math.abs(w.o - l.o) <= 6 && Math.min(w.t1, l.t1) - Math.max(w.t0, l.t0) > 200));
  });
  const onFloorEdge = (g: number, o: number, t0: number, t1: number) => floorEdges[g].some((l) => Math.abs(l.o - o) <= 3 && Math.min(l.t1, t1) - Math.max(l.t0, t0) >= (t1 - t0) * 0.8);
  /** 軸 g の位置 o（±6mm）で、区間 [t0,t1] のうち「壁の色の塗り」の輪郭が通っている長さ */
  const wallFillCover = (g: number, o: number, t0: number, t1: number) =>
    intervalsLength(
      mergeIntervals(
        wallFillLines[g]
          .filter((l) => Math.abs(l.o - o) <= 6)
          .map((l) => [Math.max(t0, l.t0), Math.min(t1, l.t1)] as [number, number])
          .filter(([a, b]) => b > a),
        20,
      ),
    );
  let fillDrawn = false;
  const lines = groupLines.map(mergeCollinear);
  // 点線を短い線分で描いたもの（引込み戸の隠れ線など）の並び
  const trains = lines.map(dashTrains);
  // 線種が破線の線（1 本の線に破線の指定が付いたもの）も同じ隠れ線。30cm 以上のものだけ
  // （実線だけを見ていて、引込み戸の戸袋まで開口に数え、幅 0.8m の戸が 1.7m の引違い戸になっていた）。切り替え: globalThis.__NO_DASH_POCKET
  if (!(globalThis as { __NO_DASH_POCKET?: boolean }).__NO_DASH_POCKET) {
    for (const s of allSegs) {
      if (!s.dashed || s.source === 'fill' || segLen(s) < 300) continue;
      const gi = assignGroup(s, groups, (1.2 * Math.PI) / 180);
      if (gi < 0) continue;
      const g = groups[gi];
      const ta = s.a.x * g.u.x + s.a.y * g.u.y;
      const tb = s.b.x * g.u.x + s.b.y * g.u.y;
      trains[gi].push({ o: ((s.a.x + s.b.x) / 2) * g.n.x + ((s.a.y + s.b.y) / 2) * g.n.y, t0: Math.min(ta, tb), t1: Math.max(ta, tb) });
    }
  }
  const pockets: Pocket[] = [];

  // 壁が塗りつぶしで描かれている図面では、塗りの輪郭だけを壁候補にする（家具・サッシ等の線を除外できる）
  {
    let fillPairLen = 0;
    let fillLong = 0;
    let fillLen = 0;
    let strokeHeavyLen = 0;
    lines.forEach((ls) => {
      for (const l of ls) {
        if (l.fill) {
          fillLen += l.t1 - l.t0;
          if (l.t1 - l.t0 >= 400) fillLong++;
        } else if (l.heavy) strokeHeavyLen += l.t1 - l.t0;
      }
      // 柱の塗り（105〜120mm の正方形）は壁の塗りではないので、40cm 以上の辺だけを見る
      const fl = ls.filter((l) => l.fill && l.t1 - l.t0 >= 400);
      for (let i = 0; i < fl.length; i++)
        for (let j = i + 1; j < fl.length; j++) {
          const d = fl[j].o - fl[i].o;
          if (d > 300) break;
          if (d < 60) continue;
          fillPairLen += Math.max(0, Math.min(fl[i].t1, fl[j].t1) - Math.max(fl[i].t0, fl[j].t0));
        }
    });
    // 壁は線で描き、造作・家具だけを塗りで描く図面（ご契約後の平面詳細図: 靴箱・カウンターの灰色の塗りが十数本）は「塗りの壁」ではない。
    // 塗りの壁の図面は、40cm 以上の塗りの辺が 63〜268 本・塗りの輪郭が太線の 3 割以上ある（手元の 12 邸）。
    // 平面詳細図は 8〜17 本・1 割前後（事例38・事例15）で、ここを塗りの壁と判断すると線の壁がすべて候補から外れて階が読めなかった
    fillDrawn = !!O.fillWalls || (fillPairLen > 8000 && (fillLong >= 25 || fillLen >= strokeHeavyLen * 0.5));
    if ((globalThis as { __DBG_PLANS?: boolean }).__DBG_PLANS) console.log('fillPairLen', Math.round(fillPairLen), 'fillLong', fillLong, 'fillLenM', Math.round(fillLen / 1000), 'strokeHeavyLenM', Math.round(strokeHeavyLen / 1000), 'fillDrawn', fillDrawn);
    if (fillDrawn) for (const ls of lines) for (const l of ls) l.eligible = l.fill;
  }

  // ---- ペア候補とヒストグラム ----
  interface Pair {
    g: number;
    i: number;
    j: number;
    d: number;
    t0: number;
    t1: number;
  }
  const pairs: Pair[] = [];
  const binSize = 5;
  const hist = new Float64Array(Math.ceil((O.maxThickness - O.minThickness) / binSize));
  lines.forEach((ls, g) => {
    // ls は o でソート済み
    for (let i = 0; i < ls.length; i++) {
      const A = ls[i];
      if (!A.eligible) continue;
      for (let j = i + 1; j < ls.length; j++) {
        const B = ls[j];
        const d = B.o - A.o;
        if (d > O.maxThickness) break;
        if (d < O.minThickness || !B.eligible) continue;
        const t0 = Math.max(A.t0, B.t0);
        const t1 = Math.min(A.t1, B.t1);
        if (t1 - t0 < 60) continue;
        pairs.push({ g, i, j, d, t0, t1 });
      }
    }
  });
  const solidMemo = new Map<Pair, boolean>();
  /** 濃い色で塗りつぶした帯の両側の線か（図面に多い厚みかどうかによらず壁） */
  const isSolidPair = (p: Pair): boolean => {
    if (!O.solidBand || p.d < 60 || p.d > 350 || p.t1 - p.t0 < 300 || !lines[p.g][p.i].fill || !lines[p.g][p.j].fill) return false;
    let r = solidMemo.get(p);
    if (r == null) {
      const { u, n } = groups[p.g];
      const o = (lines[p.g][p.i].o + lines[p.g][p.j].o) / 2;
      solidMemo.set(p, (r = O.solidBand((t, k) => ({ x: u.x * t + n.x * (o + k), y: u.y * t + n.y * (o + k) }), p.t0, p.t1, p.d)));
    }
    return r;
  };
  // 入れ子のペアを除外: 壁の2本の線の間にあるサッシ線などとの組は壁ではない
  {
    const bracket = new Map<string, [number, number, number][]>();
    // 仮の主要壁厚（長さ加重の最頻値）: 二重壁の判定に使う
    let domT = 0;
    {
      const h = new Map<number, number>();
      for (const q of pairs) {
        const b = Math.round(q.d / 5) * 5;
        h.set(b, (h.get(b) ?? 0) + (q.t1 - q.t0));
      }
      let best = 0;
      // 手描き風の図面では、図面枠の二重線（51mm・全長 40m）のほうが、短く切れた壁の面より長くなる。壁になり得る厚みだけで決める
      for (const [b, v] of h) if (v > best && !(O.wavy && b < 75)) { best = v; domT = b; }
    }
    {
      // デバッグ: __WALLDBG_O = [min, max] の範囲にある線とペアを出力
      const rng = (globalThis as any).__WALLDBG_O as [number, number] | undefined;
      if (rng) {
        for (let g = 0; g < lines.length; g++) for (const l of lines[g]) if (Math.abs(l.o) >= rng[0] && Math.abs(l.o) <= rng[1]) console.log('LINE', g, JSON.stringify({ o: Math.round(l.o), t0: Math.round(l.t0), t1: Math.round(l.t1), heavy: l.heavy, eligible: l.eligible, width: l.width }));
        for (const q of pairs) { const qo = (lines[q.g][q.i].o + lines[q.g][q.j].o) / 2; if (Math.abs(qo) >= rng[0] && Math.abs(qo) <= rng[1]) console.log('PAIR', q.g, JSON.stringify({ o: Math.round(qo), d: Math.round(q.d), t0: Math.round(q.t0), t1: Math.round(q.t1), i: q.i, j: q.j })); }
      }
    }
    for (let qi = 0; qi < pairs.length; qi++) {
      const q = pairs[qi];
      if (q.d > 260) continue;
      // 二重壁（外壁の内側にもう 1 枚の壁）: 間の線が 1 本だけで、両側がそれぞれ壁厚になる太線なら、サッシ線ではなく壁面
      {
        const ls = lines[q.g];
        const inner = [];
        for (let k = q.i + 1; k < q.j; k++) {
          const C = ls[k];
          if (C.o <= ls[q.i].o + 3 || C.o >= ls[q.j].o - 3) continue;
          if (Math.min(C.t1, q.t1) - Math.max(C.t0, q.t0) > (q.t1 - q.t0) * 0.3) inner.push(k);
        }
        // 間の線が 2 本でも、2 枚の帯の面が 8mm 以内で重なっているだけなら 1 本と同じ（外壁の外側にもう 1 枚の帯を重ねて描く図面:
        // 帯どうしが 5mm 重なり、面の線が 2 本並ぶ。1 本だけを条件にしていて、2 階の外壁 2 辺が丸ごと読めず、窓も出ていなかった）
        const innerOs = inner.map((k) => ls[k].o);
        const oneFace = inner.length === 1 || (inner.length === 2 && !(globalThis as { __NO_DOUBLE_FACE_PAIR?: boolean }).__NO_DOUBLE_FACE_PAIR && Math.abs(innerOs[1] - innerOs[0]) <= 8 && inner.every((k) => ls[k].heavy));
        if (oneFace && q.t1 - q.t0 >= 600) {
          const C = inner.map((k) => ls[k]).sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0))[0];
          const ov = Math.min(C.t1, q.t1) - Math.max(C.t0, q.t0);
          const cLo = Math.min(...innerOs);
          const cHi = Math.max(...innerOs);
          // 引違い戸の 3 本線や棚の線（間隔が狭い・短い）は対象外: 両側の間隔が壁厚相当で、長さもある場合だけ
          // 両側の間隔がどちらも主要な壁厚（±12%）であること（収納のパイプ・棚の線は間隔が壁厚と違う）
          const nearT = (d: number) => d >= Math.max(O.minThickness, 75) && (domT <= 0 || Math.abs(d - domT) <= Math.max(O.wavy ? 20 : 12, domT * 0.12));
          if (C.heavy && ov > (q.t1 - q.t0) * 0.5 && C.t1 - C.t0 >= 600 && nearT(cHi - ls[q.i].o) && nearT(ls[q.j].o - cLo)) {
            if ((globalThis as any).__WALLDBG_O) console.log('DOUBLE', q.g, JSON.stringify({ o0: Math.round(ls[q.i].o), oc: Math.round(C.o), o1: Math.round(ls[q.j].o), t0: Math.round(q.t0), t1: Math.round(q.t1), ct0: Math.round(C.t0), ct1: Math.round(C.t1), cw: C.width }));
            continue;
          }
        }
      }
      for (let k = q.i + 1; k < q.j; k++) {
        const key = `${q.g}:${k}`;
        if (!bracket.has(key)) bracket.set(key, []);
        bracket.get(key)!.push([q.t0, q.t1, qi]);
      }
    }
    const keep = pairs.filter((p) => {
      if (isSolidPair(p)) return true;
      const ls = lines[p.g];
      const nearDom = domT > 0 && Math.abs(p.d - domT) <= Math.max(10, domT * 0.1);
      const lenOf = (k: number) => ls[k].t1 - ls[k].t0;
      const sameFace = isSkewed(groups[p.g].theta) && !(globalThis as { __NO_SKEW_REFINE?: boolean }).__NO_SKEW_REFINE;
      const ivs: [number, number][] = [];
      // この組と重なる区間だけを、組の範囲に切って見る（線の多い図面では 1 本の線に数万の区間が付く。全部を並べ替えると分単位かかる）
      const nested = (qi: number): boolean => {
        if (!nearDom) return true;
        // 主要な壁厚のペアは、壁面を共有して相手の線が壁面より短い組（壁面と、接する階段の塗り・家具の輪郭）では入れ子にしない
        const q = pairs[qi];
        // 斜めの壁は、同じ面の塗りの縁と線が 1〜2mm 離れて 2 本に残る。その 1〜2mm の差の組は「外側の別の壁」ではない（数えると両方とも捨てられ、壁の途中が消える）
        if (sameFace && Math.abs(ls[q.i].o - ls[p.i].o) <= 3 && Math.abs(ls[q.j].o - ls[p.j].o) <= 3) return false;
        if (q.i === p.i) return lenOf(q.j) >= 0.6 * lenOf(p.j);
        if (q.j === p.j) return lenOf(q.i) >= 0.6 * lenOf(p.i);
        // ずれて重なる 2 枚の壁（収納の奥の壁と階段室の壁を 12cm ずらして並べた厚い壁など）: どちらも主要な壁厚で、
        // 面の線が互い違いに並ぶ（A の面・B の面・A の面・B の面）。互いに「相手の 2 本の間にある線との組」になって
        // 両方とも捨てられ、厚い壁が丸ごと読めていなかった（事例04 3 階: 階段の突き当たりの壁 31cm。洋室とホールがつながる）
        if (!(globalThis as { __NO_OFFSET_DOUBLE_WALL?: boolean }).__NO_OFFSET_DOUBLE_WALL) {
          const qDom = Math.abs(q.d - domT) <= Math.max(10, domT * 0.1);
          const interleaved = (q.i < p.i && p.i < q.j && q.j < p.j) || (p.i < q.i && q.i < p.j && p.j < q.j);
          if (qDom && interleaved && Math.abs(ls[q.i].o - ls[p.i].o) >= 50 && Math.min(p.t1, q.t1) - Math.max(p.t0, q.t0) >= 600) return false;
        }
        return true;
      };
      for (const k of [p.i, p.j])
        for (const [a, b, qi] of bracket.get(`${p.g}:${k}`) ?? []) {
          if (b <= p.t0 || a >= p.t1) continue;
          if (nested(qi)) ivs.push([Math.max(a, p.t0), Math.min(b, p.t1)]);
        }
      return intervalsLength(mergeIntervals(ivs)) < (p.t1 - p.t0) * 0.5;
    });
    pairs.length = 0;
    pairs.push(...keep);
  }
  // 最近接ペアのみでヒストグラムを作る（同じ線の遠いペアはノイズになりやすい）
  {
    const claimedPlus = new Map<string, [number, number][]>();
    const claimedMinus = new Map<string, [number, number][]>();
    const sorted = pairs.slice().sort((a, b) => a.d - b.d);
    for (const p of sorted) {
      const kp = `${p.g}:${p.i}`;
      const km = `${p.g}:${p.j}`;
      const cp = claimedPlus.get(kp) ?? [];
      const cm = claimedMinus.get(km) ?? [];
      const eff = subtractIntervals([p.t0, p.t1], mergeIntervals([...cp, ...cm]));
      const L = intervalsLength(eff);
      if (L <= 0) continue;
      const bin = Math.floor((p.d - O.minThickness) / binSize);
      if (bin >= 0 && bin < hist.length) hist[bin] += L;
      claimedPlus.set(kp, [...cp, ...eff]);
      claimedMinus.set(km, [...cm, ...eff]);
    }
  }
  const peaks = thicknessPeaks(hist, binSize, O.minThickness);
  // 手描き風の図面では、同じ厚みの壁が 91〜118mm のように散らばる（両側の面がそれぞれ揺れるので、CAD の図面の幅では外壁が抜ける）
  const matchesPeak = (d: number) => peaks.some((p) => Math.abs(d - p) <= Math.max(O.wavy && p >= 80 ? 20 : 12, p * 0.1));

  // ---- 壁片の確定（近い相手を優先） ----
  const pieces: WallPiece[] = [];
  const pieceLines: [number, number][] = [];
  const infills: Infill[] = [];
  const infillLines: [number, number][] = [];
  /** 仕上げと下地の線を重ねて描いた壁（1 枚の壁に太線 3〜4 本）の長さの合計 */
  let layeredLen = 0;
  const claimedPlus = new Map<string, [number, number][]>();
  const claimedMinus = new Map<string, [number, number][]>();
  const accepted = pairs.filter((p) => (O.fillWalls ? O.fillWalls.some((d) => Math.abs(d - p.d) < 3) : matchesPeak(p.d) || isSolidPair(p))).sort((a, b) => a.d - b.d);
  // 引込み戸の戸袋: 帯の中に「戸の隠れ線の点線」か「白抜きの半幅の溝」がある区間は、開口（infill）ではなく壁のまま
  const pocketsFor = (g: number, A: Line, B: Line, center: number, d: number, t0: number, t1: number): [number, number][] => {
    const out: [number, number][] = [];
    // 白抜きが全幅で抜けている区間（開口そのもの）
    const fulls: [number, number][] = [];
    for (const poly of masks) {
      const spans = maskSpans(poly, groups[g], center, d);
      if (!spans.length) continue;
      const maxCover = Math.max(...spans.map((s) => s.cover));
      const fullThr = Math.max(0.5, Math.min(0.75, maxCover));
      for (const sp of spans) {
        if (sp.t1 <= t0 || sp.t0 >= t1) continue;
        if (sp.cover >= fullThr) {
          fulls.push([sp.t0, sp.t1]);
          continue;
        }
        if (sp.cover < 0.25 || sp.t1 - sp.t0 < 150) continue;
        out.push([sp.t0, sp.t1]);
        pockets.push({ g, o: center, t0: sp.t0, t1: sp.t1, sSign: sp.sSign });
      }
    }
    for (const tr of trains[g]) {
      if (tr.o <= A.o + 3 || tr.o >= B.o - 3 || tr.t1 <= t0 || tr.t0 >= t1) continue;
      // 白抜きが全幅で抜けている所の点線は、開口の中で開けた戸が重なる位置（片引き窓の FIX の前など）であって戸袋ではない
      const inOpen = intervalsLength(fulls.map(([a, b]) => [Math.max(a, tr.t0), Math.min(b, tr.t1)] as [number, number]).filter(([a, b]) => b > a));
      if (inOpen > (tr.t1 - tr.t0) * 0.5) continue;
      // 戸袋の裏付け: 戸の通る溝の線（壁芯から壁厚の 0.15〜0.45 倍の所に、点線の区間の 6 割以上に沿う線）があること
      // （点線だけで戸袋とみなすと、折れ戸・破線の多い図面で開口が壁に変わった: 事例07の収納の前）
      const slot = lines[g].some((l) => {
        if (l.fill) return false;
        const off = Math.abs(l.o - center);
        if (off < d * 0.15 || off > d * 0.45) return false;
        return Math.min(l.t1, tr.t1) - Math.max(l.t0, tr.t0) >= (tr.t1 - tr.t0) * 0.6;
      });
      if (!slot) continue;
      out.push([tr.t0, tr.t1]);
      pockets.push({ g, o: center, t0: tr.t0, t1: tr.t1, sSign: Math.sign(Math.round(tr.o - center)) });
    }
    return mergeIntervals(out);
  };
  for (const p of accepted) {
    const kp = `${p.g}:${p.i}`;
    const km = `${p.g}:${p.j}`;
    const cp = claimedPlus.get(kp) ?? [];
    const cm = claimedMinus.get(km) ?? [];
    const eff = subtractIntervals([p.t0, p.t1], mergeIntervals([...cp, ...cm]));
    if (!eff.length) continue;
    claimedPlus.set(kp, [...cp, ...eff]);
    claimedMinus.set(km, [...cm, ...eff]);
    const ls = lines[p.g];
    const A = ls[p.i];
    const B = ls[p.j];
    const center = (A.o + B.o) / 2;
    // 間にある平行線（窓・引戸の記号）。扉の軌跡など1本だけの線は除外し、2本以上の異なる位置の線を要求
    // 斜めの壁は、向き（グループの角度）と実際の線の角度がわずかに違い、長い塗りの面と、柱の間ごとの面の線とで位置が 10mm ほどずれる。
    // その面の線を「間の線」と数えると、壁の 1 区間が窓とみなされて消える（地下の車庫の奥の壁に 1.7m の穴）
    const faceTol = isSkewed(groups[p.g].theta) && !(globalThis as { __NO_SKEW_FACE?: boolean }).__NO_SKEW_FACE ? 12 : 3;
    const betweenLines: Line[] = [];
    for (let k = p.i + 1; k < p.j; k++) {
      const C = ls[k];
      if (C.o <= A.o + faceTol || C.o >= B.o - faceTol) continue;
      betweenLines.push(C);
    }
    // 平面詳細図の壁は、仕上げの面と下地（柱・間柱）の面を、どちらも太線で 8〜45mm 離して描く（1 枚の壁に線が 3〜4 本）。
    // 下地の太線と、仕上げとの間の細線は壁の層で、サッシ・引戸の線ではない。数えると、外壁が丸ごと「窓」になって階が読めない。
    // サッシ・戸の線は細線で、面から離れている。切り替え: globalThis.__NO_LAYERED_WALL
    if (heavyT != null && !A.fill && !B.fill && A.heavy && B.heavy && !(globalThis as { __NO_LAYERED_WALL?: boolean }).__NO_LAYERED_WALL) {
      const LAYER = 60;
      const inPair = (C: Line) => Math.min(C.t1, p.t1) - Math.max(C.t0, p.t0) >= (p.t1 - p.t0) * 0.6;
      const structural = betweenLines.filter((C) => C.heavy && !C.fill && inPair(C));
      const inA = Math.max(A.o, ...structural.filter((C) => C.o - A.o <= LAYER).map((C) => C.o));
      const inB = Math.min(B.o, ...structural.filter((C) => B.o - C.o <= LAYER).map((C) => C.o));
      if ((inA > A.o || inB < B.o) && inB - inA >= O.minThickness) {
        const rest = betweenLines.filter((C) => C.o > inA + faceTol && C.o < inB - faceTol);
        betweenLines.length = 0;
        betweenLines.push(...rest);
        layeredLen += intervalsLength(eff);
      } else if (betweenLines.length >= 2 && betweenLines.every((C) => C.o - A.o <= 30 || B.o - C.o <= 30 || Math.min(C.t1, p.t1) - Math.max(C.t0, p.t0) < 150)) {
        // 下地の線が細線のもの: 両面から同じだけ（±8mm）内側に 1 本ずつあり、真ん中には何も無い
        const da = Math.max(0, ...betweenLines.filter((C) => C.o - A.o <= 30 && inPair(C)).map((C) => C.o - A.o));
        const db = Math.max(0, ...betweenLines.filter((C) => B.o - C.o <= 30 && inPair(C)).map((C) => B.o - C.o));
        if (da > 0 && db > 0 && Math.abs(da - db) <= 8) betweenLines.length = 0;
      }
    }
    for (const e of eff) {
      if (e[1] - e[0] < 40) continue;
      const inf: [number, number][] = [];
      const rel = betweenLines.filter((C) => Math.min(C.t1, e[1]) - Math.max(C.t0, e[0]) >= 150);
      const offs = new Set(rel.map((C) => Math.round(C.o)));
      if (offs.size >= 2) {
        const pk = pocketsFor(p.g, A, B, center, p.d, e[0], e[1]);
        for (const bm of mergeIntervals(rel.map((C) => [C.t0, C.t1] as [number, number]), 30)) {
          const s0 = Math.max(e[0], bm[0]);
          const t = Math.min(e[1], bm[1]);
          if (t - s0 < 250) continue;
          // 区間の中の線が 1 本だけで、壁の塗り（グレーの塗り）が両面とも続いている所は、窓・引戸ではなく壁の芯線
          // （事例03 1 階: 芯線だけの 2.9m の壁が引戸になっていた）。
          // 塗りだけでは決めない: 塗りの上にサッシを描く図面（事例05）では、窓の所も塗りが続いている
          const here = new Set(rel.filter((C) => Math.min(C.t1, t) - Math.max(C.t0, s0) >= 150 && !onFloorEdge(p.g, C.o, s0, t)).map((C) => Math.round(C.o)));
          const fc = (oo: number) => fillCover(p.g, oo, s0, t);
          if (here.size < 2 && fc(A.o) >= (t - s0) * 0.8 && fc(B.o) >= (t - s0) * 0.8) continue;
          for (const part of subtractIntervals([s0, t], pk)) if (part[1] - part[0] >= 250) inf.push(part);
        }
      }
      for (const [s0, t] of inf) {
        infills.push({ g: p.g, o: center, d: p.d, t0: s0, t1: t, lines: rel.length });
        infillLines.push([p.i, p.j]);
      }
      for (const part of subtractIntervals(e, inf)) {
        if (part[1] - part[0] >= 40) {
          pieces.push({ g: p.g, o: center, d: p.d, t0: part[0], t1: part[1] });
          pieceLines.push([p.i, p.j]);
        }
      }
    }
  }
  // 壁の塗りの上に白抜きで開口を描く図面（ARCHITREND のカラー・グレーの平面図）では、窓も戸も必ず白抜きになっている。
  // 壁の塗りが両面とも続いていて白抜きの無い区間にある平行線は、窓・引戸の記号ではなく壁の中を通る線
  // （土間のタイルの見切り・壁芯の線・壁付けの造作の縁）なので、壁に戻す。開口は白抜きの幅どおりになる。
  // 事例36 1 階: 玄関と土間収納の間の柱と壁 52cm が「引戸」、土間収納の外壁 1.8m が「窓」に。
  // 事例01 1 階: LDK と玄関の間の壁 1.1m が「引戸」に。事例18・事例07: 窓の無い外壁に 6m・2.8m の「窓」。
  // 窓の幅も、隣の壁の中の線まで延びて 2,180・2,780・5,010 などになっていた（白抜きは 1,690・2,600＋1,235）
  let maskStyle = false;
  if (masks.length && infills.length && !(globalThis as { __NO_FILLWALL?: boolean }).__NO_FILLWALL) {
    const filled = (f: Infill, a: number, b: number) =>
      wallFillCover(f.g, f.o - f.d / 2, a, b) >= (b - a) * 0.8 && wallFillCover(f.g, f.o + f.d / 2, a, b) >= (b - a) * 0.8;
    // 白抜きが壁厚の全幅で抜けている区間
    const fullOf = (f: Infill): [number, number][] =>
      mergeIntervals(
        masks.flatMap((poly) => {
          const spans = maskSpans(poly, groups[f.g], f.o, f.d);
          if (!spans.length) return [];
          const fullThr = Math.max(0.5, Math.min(0.75, Math.max(...spans.map((sp) => sp.cover))));
          return spans
            .filter((sp) => sp.cover >= fullThr && sp.t1 > f.t0 && sp.t0 < f.t1)
            .map((sp) => [Math.max(f.t0, sp.t0), Math.min(f.t1, sp.t1)] as [number, number]);
        }),
      );
    const fulls = infills.map(fullOf);
    // この図面が「塗り＋白抜き」の描き方か: 塗りの壁の中の infill の半分以上（3 か所以上）が白抜きになっている
    const onFill = infills.map((f, k) => (filled(f, f.t0, f.t1) ? k : -1)).filter((k) => k >= 0);
    // 壁の中を端から端まで通る色の線（部屋の面積を拾う線）があると、並んだ窓が 1 つの長い infill につながり、白抜きは長さの半分に満たない。
    // 開口の幅の白抜きが中にあれば、白抜きで描かれていると数える（外壁の 1 面がまるごと幅 3〜10m の窓になっていた）。切り替え: globalThis.__NO_WIDE_MASKED
    const wideMasked = !(globalThis as { __NO_WIDE_MASKED?: boolean }).__NO_WIDE_MASKED;
    const masked = onFill.filter((k) => intervalsLength(fulls[k]) >= (infills[k].t1 - infills[k].t0) * 0.5 || (wideMasked && infills[k].t1 - infills[k].t0 >= 1800 && fulls[k].some(([a, b]) => b - a >= 500)));
    if (masked.length >= 3 && masked.length >= onFill.length * 0.5) {
      maskStyle = true;
      const keepInf: Infill[] = [];
      const keepLines: [number, number][] = [];
      infills.forEach((f, k) => {
        const back = subtractIntervals([f.t0, f.t1], fulls[k]).filter(([a, b]) => b - a >= 40 && filled(f, a, b));
        if (!back.length) {
          keepInf.push(f);
          keepLines.push(infillLines[k]);
          return;
        }
        for (const [a, b] of back) {
          pieces.push({ g: f.g, o: f.o, d: f.d, t0: a, t1: b });
          pieceLines.push(infillLines[k]);
        }
        for (const [a, b] of subtractIntervals([f.t0, f.t1], back)) {
          if (b - a < 250) {
            // 残りが短い（25cm 未満）ときは開口の候補にしない
            if (b - a >= 40) {
              pieces.push({ g: f.g, o: f.o, d: f.d, t0: a, t1: b });
              pieceLines.push(infillLines[k]);
            }
            continue;
          }
          keepInf.push({ ...f, t0: a, t1: b });
          keepLines.push(infillLines[k]);
        }
      });
      infills.length = 0;
      infills.push(...keepInf);
      infillLines.length = 0;
      infillLines.push(...keepLines);
    }
  }
  // 階段の踏面のような「はしご状」の繰り返し（線を両側で共有する4組以上の並び）を除外
  {
    const drop = new Set<number>();
    const ov = (a: WallPiece, b: WallPiece) => Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0) > 0.5 * Math.min(a.t1 - a.t0, b.t1 - b.t0);
    const nextOf = (k: number) =>
      pieces.findIndex((q, qi) => qi !== k && q.g === pieces[k].g && pieceLines[qi][0] === pieceLines[k][1] && ov(q, pieces[k]));
    const hasPrev = (k: number) =>
      pieces.some((q, qi) => qi !== k && q.g === pieces[k].g && pieceLines[qi][1] === pieceLines[k][0] && ov(q, pieces[k]));
    for (let k = 0; k < pieces.length; k++) {
      if (hasPrev(k)) continue;
      const chain = [k];
      let cur = k;
      for (let guard = 0; guard < 50; guard++) {
        const n = nextOf(cur);
        if (n < 0 || chain.includes(n)) break;
        chain.push(n);
        cur = n;
      }
      if (chain.length >= 4) chain.forEach((c) => drop.add(c));
    }
    if (drop.size) {
      const kept = pieces.filter((_, k) => !drop.has(k));
      pieces.length = 0;
      pieces.push(...kept);
    }
  }

  // 平面詳細図モード: 細線の帯を壁片に加える（同じ所にある通常の壁片と重なっても mergeAxes でまとまる）
  if (O.bands) {
    for (const b of bandPieces(lines)) {
      pieces.push(b);
      pieceLines.push([-1, -1]);
    }
  }
  // 芯の上へ寄せたサッシ: 向きと位置を出し、両脇に柱・枠の壁片を置く
  const sashAt = (O.sashes ?? []).flatMap((w) => {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const g = groups.findIndex((q) => Math.abs((w.b.x - w.a.x) * q.n.x + (w.b.y - w.a.y) * q.n.y) < L * 0.03);
    if (g < 0) return [];
    const { u, n } = groups[g];
    const [ta, tb] = [w.a.x * u.x + w.a.y * u.y, w.b.x * u.x + w.b.y * u.y];
    return [{ g, o: ((w.a.x + w.b.x) * n.x + (w.a.y + w.b.y) * n.y) / 2, d: w.depth, t0: Math.min(ta, tb), t1: Math.max(ta, tb) }];
  });
  for (const w of sashAt) {
    const row = sashAt.filter((q) => q.g === w.g && Math.abs(q.o - w.o) <= 25).map((q) => [q.t0, q.t1] as [number, number]);
    for (const e of [[w.t0 - 100, w.t0], [w.t1, w.t1 + 100]] as [number, number][])
      for (const [t0, t1] of subtractIntervals(e, row)) if (t1 - t0 >= 20) {
          pieces.push({ g: w.g, o: w.o, d: w.d, t0, t1 });
          pieceLines.push([-1, -1]);
        }
  }
  // 壁芯線の中に常に線がある図面（芯線表記）では infill を無効化
  const pieceLen = pieces.reduce((s, p) => s + (p.t1 - p.t0), 0);
  const infillLen = infills.reduce((s, p) => s + (p.t1 - p.t0), 0);
  const useInfill = infillLen < (pieceLen + infillLen) * 0.4;
  if ((globalThis as any).__WALLDBG) {
    console.log('INFILL', Math.round(infillLen), 'PIECES', Math.round(pieceLen), 'useInfill', useInfill, 'pockets', pockets.length);
    for (const pk of pockets) console.log('POCKET', pk.g, Math.round(pk.o), Math.round(pk.t0), Math.round(pk.t1), 'sSign', pk.sSign);
  }
  if (!useInfill) {
    for (const f of infills) pieces.push({ g: f.g, o: f.o, d: f.d, t0: f.t0, t1: f.t1 });
    infills.length = 0;
  }

  // ---- 同一軸の壁片を統合 ----
  const maxPeak = peaks.length ? Math.max(...peaks) : 150;
  const minPeak = peaks.length ? Math.min(...peaks) : 120;
  const joinGap = Math.min(maxPeak + 80, 330);
  const axes = mergeAxes(pieces, joinGap);

  // ---- 開き戸（円弧記号）を先に確定 ----
  const openings: DetectedOpening[] = [];
  // 塗りの壁の上の白抜き（戸・窓の所）を除いた壁の区間。戸の向きと、戸の入る切れ目を見るときに使う
  const solidOf = new Map<Axis, [number, number][]>();
  const solids = (ax: Axis): [number, number][] => {
    let v = solidOf.get(ax);
    if (!v) {
      const cut = masks.flatMap((poly) => maskSpans(poly, groups[ax.g], ax.o, ax.d).filter((q) => q.cover >= 0.5).map((q) => [q.t0, q.t1] as [number, number]));
      v = ax.pieces.flatMap((p) => subtractIntervals([p.t0, p.t1], cut));
      solidOf.set(ax, v);
    }
    return v;
  };
  // 壁の帯がはっきりしている図面（骨組みから読んだ壁）では、戸は必ず壁の切れ目にある: 吊元 c から弧の端 e までのうち、壁の中を通る割合
  // 壁を塗りで描いた図面も同じ（元の動きに戻す切り替え: globalThis.__NO_FILL_DOOR_SIDE）
  const inWall = O.fillWalls || (fillDrawn && !(globalThis as { __NO_FILL_DOOR_SIDE?: boolean }).__NO_FILL_DOOR_SIDE)
    ? (c: Vec2, e: Vec2): number => {
        const L = Math.hypot(e.x - c.x, e.y - c.y) || 1;
        let best = 0;
        for (const ax of axes) {
          const grp = groups[ax.g];
          if (Math.abs((e.x - c.x) * grp.n.x + (e.y - c.y) * grp.n.y) > L * 0.12) continue;
          const off = ((c.x + e.x) / 2) * grp.n.x + ((c.y + e.y) / 2) * grp.n.y - ax.o;
          if (Math.abs(off) > ax.d / 2 + 70) continue;
          const tc = c.x * grp.u.x + c.y * grp.u.y;
          const te = e.x * grp.u.x + e.y * grp.u.y;
          const [a, b] = [Math.min(tc, te), Math.max(tc, te)];
          best = Math.max(best, intervalsLength(solids(ax).map((p) => [Math.max(a, p[0]), Math.min(b, p[1])] as [number, number]).filter(([x, y]) => y > x)) / L);
        }
        return best;
      }
    : undefined;
  // 通り口の印（passMarks.ts）は、閉じた戸の真ん中（両開きは 2 枚の合わせ目 = 弧の端）を直角に横切る。弧の両端のうち、印が横切るほうが閉じた位置。
  // 元に戻す切り替え: globalThis.__NO_DOOR_SIDE_MARK
  const passMarks = arcs.length && !(globalThis as { __NO_DOOR_SIDE_MARK?: boolean }).__NO_DOOR_SIDE_MARK ? detectPassMarks(allSegs, arcs) : [];
  const marked = passMarks.length
    ? (c: Vec2, e: Vec2): boolean => {
        const L = Math.hypot(e.x - c.x, e.y - c.y);
        return marksCrossing(passMarks, c, e, L * 0.25, L * 1.08, 0) > 0;
      }
    : undefined;
  /** 骨組みから読んだ壁の、両脇に壁片がある切れ目に、吊元 c から弧の端 e までが収まるか。切り替え: globalThis.__NO_DOOR_IN_GAP */
  const inGap = O.fillWalls && !(globalThis as { __NO_DOOR_IN_GAP?: boolean }).__NO_DOOR_IN_GAP
    ? (c: Vec2, e: Vec2): boolean => {
        const L = Math.hypot(e.x - c.x, e.y - c.y) || 1;
        return axes.some((ax) => {
          const { u, n } = groups[ax.g];
          if (Math.abs((e.x - c.x) * n.x + (e.y - c.y) * n.y) > L * 0.12) return false;
          if (Math.abs(((c.x + e.x) / 2) * n.x + ((c.y + e.y) / 2) * n.y - ax.o) > ax.d / 2 + 70) return false;
          const [tc, te] = [c.x * u.x + c.y * u.y, e.x * u.x + e.y * u.y];
          const [a, b] = [Math.min(tc, te), Math.max(tc, te)];
          if (intervalsLength(ax.pieces.map((p) => [Math.max(a, p.t0), Math.min(b, p.t1)] as [number, number]).filter(([x, y]) => y > x)) > L * 0.2) return false;
          const over = Math.max(150, L * 0.12);
          return ax.pieces.some((p) => Math.abs(p.t1 - a) <= over) && ax.pieces.some((p) => Math.abs(p.t0 - b) <= over);
        });
      }
    : undefined;
  const doors = detectDoorSymbols(arcs, allSegs, groups, heavyT, inWall, marked, inGap, arcs.length ? doorTicks(allSegs) : undefined);
  if ((globalThis as any).__WALLDBG) for (const dr of doors) console.log('DOOR', dr.g, Math.round(dr.o), Math.round(dr.t0), Math.round(dr.t1), 'curvedUsed', curved.used.size, 'arcsLeft', arcs.length);
  for (const dr of doors) {
    const span = (a: Axis) => {
      const all = [...a.pieces.map((p) => [p.t0, p.t1]), ...a.openings.map((p) => [p.t0, p.t1])];
      return all.some(([t0, t1]) => dr.t0 < t1 + 600 && dr.t1 > t0 - 600);
    };
    let ax = axes.find((a) => a.g === dr.g && Math.abs(a.o - dr.o) <= a.d / 2 + (O.fillWalls ? 70 : 15) && span(a));
    // 吊元は壁の芯ではなく面の側に描かれる。厚い壁・半分ずつ塗った壁では芯から 10cm 以上離れるので、
    // 戸の幅がまるごと切れ目に入る壁（切れ目の端が戸の端から 9cm まで）があれば、その壁の戸とする
    if (!(globalThis as { __NO_DOOR_IN_GAP?: boolean }).__NO_DOOR_IN_GAP) {
      const fits = (a: Axis) => {
        const end = (t: number, side: 1 | -1) => solids(a).some((p) => Math.abs((side > 0 ? p[0] : p[1]) - t) <= 90 && p[1] - p[0] >= 100);
        const over = solids(a).reduce((n, p) => n + Math.max(0, Math.min(p[1], dr.t1) - Math.max(p[0], dr.t0)), 0);
        return over < (dr.t1 - dr.t0) * 0.15 && (end(dr.t0, -1) || end(dr.t1, 1));
      };
      if (!ax || !fits(ax)) {
        const near = axes.filter((a) => a.g === dr.g && Math.abs(a.o - dr.o) <= 200 && fits(a)).sort((a, b) => Math.abs(a.o - dr.o) - Math.abs(b.o - dr.o));
        if (near.length) ax = near[0];
      }
    }
    if (!ax) {
      ax = { g: dr.g, o: dr.o, d: minPeak, pieces: [], openings: [] };
      axes.push(ax);
    }
    const op: DetectedOpening = { ...dr, o: ax.o, d: ax.d };
    // 既存の壁片と重なる部分は削る（ドア位置の線が壁として拾われた場合）
    ax.pieces = ax.pieces.flatMap((p) =>
      subtractIntervals([p.t0, p.t1], [[op.t0 + 5, op.t1 - 5]])
        .filter(([a, b]) => b - a >= 40)
        .map(([a, b]) => ({ ...p, t0: a, t1: b })),
    );
    ax.openings.push(op);
    openings.push(op);
  }

  // ---- 白い塗りで抜かれた部分（窓）----
  // 壁の塗りの上に白い長方形を重ねてガラス部分を表す描き方。壁から除き、窓とする。
  // 白抜きが壁厚の全幅に及ぶ区間だけを開口にし、半幅の区間（引込み戸の戸袋の溝）は壁のまま（戸袋として覚える）
  for (const poly of masks) {
    for (const ax of axes) {
      const grp = groups[ax.g];
      const spans = maskSpans(poly, grp, ax.o, ax.d);
      if (!spans.length) continue;
      const maxCover = Math.max(...spans.map((s) => s.cover));
      const fullThr = Math.max(0.5, Math.min(0.75, maxCover));
      // 壁の半分ほどにしか掛からず、壁の面からもはみ出している細い白帯（壁の脇の物の白抜き）: 壁のもう半分が塗りのまま残っているので、
      // 通り抜けられる開口ではない（間仕切りをまたぐ幅 2.4m の引戸に読めていた）。元に戻す切り替え: globalThis.__NO_HALF_MASK
      if (maxCover < 0.6 && !(globalThis as { __NO_HALF_MASK?: boolean }).__NO_HALF_MASK) {
        const ss = poly.map((q) => q.x * grp.n.x + q.y * grp.n.y - ax.o);
        if (Math.min(...ss) < -ax.d / 2 - 8 || Math.max(...ss) > ax.d / 2 + 8) continue;
      }
      if ((globalThis as any).__WALLDBG) console.log('MASK', Math.round(ax.o), 'd', Math.round(ax.d), spans.map((s) => `${Math.round(s.t0)}-${Math.round(s.t1)} c${s.cover.toFixed(2)}`).join(' '), 'pieces', ax.pieces.map((p) => `${Math.round(p.t0)}-${Math.round(p.t1)}`).join(' '), 'ops', ax.openings.map((p) => `${Math.round(p.t0)}-${Math.round(p.t1)}`).join(' '));
      for (const sp of spans) {
        const { t0, t1 } = sp;
        if (sp.cover < fullThr) {
          if (sp.cover >= 0.25 && t1 - t0 >= 150) pockets.push({ g: ax.g, o: ax.o, t0, t1, sSign: sp.sSign });
          continue;
        }
        if (t1 - t0 < 250 || t1 - t0 > 4600) continue;
        // 開き戸の横の FIX（袖のガラス）: 白抜きが戸の開口に少し（15cm まで）掛かっているだけなら、掛かった分を除いた残りを見る
        // （事例05 1 階の猫部屋: 戸の横の FIX 781mm の白抜きが戸の開口に 5cm 重なり、まるごと捨てられて壁になっていた）
        const over = ax.openings.filter((o) => o.t0 < t1 && o.t1 > t0);
        // 戸とガラスを 1 つの白抜きで続けて描いた所（テラスへの戸＋FIX 2 枚）: 戸を除いた残りに、壁の芯を通るガラスの線が端まであれば窓
        const beside = readingOn('doorSideGlass') && over.length > 0 && over.every((o) => o.t0 >= t0 - 60 && o.t1 <= t1 + 60);
        const glazed = (a: number, b: number) => {
          const iv: [number, number][] = [];
          for (const q of allSegs) {
            if (q.source === 'fill') continue;
            const [oa, ob] = [q.a.x * grp.n.x + q.a.y * grp.n.y - ax.o, q.b.x * grp.n.x + q.b.y * grp.n.y - ax.o];
            if (Math.abs(oa) > ax.d * 0.25 || Math.abs(ob) > ax.d * 0.25 || Math.abs(oa - ob) > 5) continue;
            const [ta, tb] = [q.a.x * grp.u.x + q.a.y * grp.u.y, q.b.x * grp.u.x + q.b.y * grp.u.y];
            const [lo, hi] = [Math.min(ta, tb), Math.max(ta, tb)];
            if (hi - lo >= 150 && lo >= a - 60 && hi <= b + 60) iv.push([Math.max(a, lo), Math.min(b, hi)]);
          }
          return intervalsLength(mergeIntervals(iv)) >= (b - a) * 0.8;
        };
        const panes = beside ? subtractIntervals([t0, t1], over.map((o) => [o.t0, o.t1] as [number, number])).filter(([a, b]) => b - a >= 250 && glazed(a, b)) : [];
        const rest = panes.length ? panes : over.length && over.every((o) => Math.min(o.t1, t1) - Math.max(o.t0, t0) <= 150) ? subtractIntervals([t0, t1], over.map((o) => [o.t0, o.t1] as [number, number])).filter(([a, b]) => b - a >= 250) : over.length ? [] : [[t0, t1] as [number, number]];
        for (const [a, b] of rest) {
          if (!ax.pieces.some((p) => p.t0 < a + 10 && p.t1 > b - 10)) continue;
          ax.pieces = ax.pieces.flatMap((p) =>
            subtractIntervals([p.t0, p.t1], [[a, b]])
              .filter(([x, y]) => y - x >= 20)
              .map(([x, y]) => ({ ...p, t0: x, t1: y })),
          );
          const op: DetectedOpening = { g: ax.g, o: ax.o, d: ax.d, t0: a, t1: b, kind: 'window', confidence: 0.75 };
          ax.openings.push(op);
          openings.push(op);
        }
      }
    }
  }

  // 端部が他の壁に接しているか
  const endJoined = (ax: Axis, t: number) => {
    const grp = groups[ax.g];
    const P = { x: grp.u.x * t + grp.n.x * ax.o, y: grp.u.y * t + grp.n.y * ax.o };
    for (const b of axes) {
      if (b.g === ax.g) continue;
      const gb = groups[b.g];
      const off = P.x * gb.n.x + P.y * gb.n.y - b.o;
      if (Math.abs(off) > b.d / 2 + ax.d / 2 + 40) continue;
      const tb = P.x * gb.u.x + P.y * gb.u.y;
      const tol = ax.d / 2 + 40;
      if ([...b.pieces, ...b.openings].some((p) => tb > p.t0 - tol && tb < p.t1 + tol)) return true;
    }
    return false;
  };

  // 仕上げと下地を重ねて描く図面か（合計 6m 以上。1 か所だけの重なりでは決めない）
  const layeredStyle = layeredLen >= 6000;
  /** 壁の帯の中（面から 25mm より内側）に、開口の線が 1 本も無いか */
  const emptyBand = (g: number, o: number, d: number, a: number, b: number) =>
    !lines[g].some((l) => Math.abs(l.o - o) < d / 2 - 25 && Math.min(l.t1, b) - Math.max(l.t0, a) >= Math.min(200, (b - a) * 0.2));
  /**
   * 骨組みから読んだ壁の切れ目に、引き戸の描き方があるか:
   *  - 壁の面の外に沿う戸の板（2〜5cm 離れた 2 本 1 組。壁の外を滑る引き戸）
   *  - 壁の中を通る 1 本の線（敷居・レール）で、両端が枠の手前で止まるもの
   */
  const slidesHere = (ax: Axis, gs: number, ge: number): boolean => {
    const gap = ge - gs;
    if (!O.fillWalls || gap < 550 || gap > 2000 || (globalThis as { __NO_GAP_SLIDE?: boolean }).__NO_GAP_SLIDE) return false;
    const own = lines[ax.g].filter((l) => !l.fill && Math.abs(l.o - ax.o) <= ax.d / 2 + 90 && l.t0 >= gs - 60 && l.t1 <= ge + 60);
    if (own.some((l) => Math.abs(l.o - ax.o) < ax.d / 2 - 15 && l.t1 - l.t0 >= gap * 0.85 && l.t0 - gs >= 5 && ge - l.t1 >= 5)) return true;
    const out = own.filter((l) => Math.abs(l.o - ax.o) > ax.d / 2 && l.t1 - l.t0 >= gap * 0.8);
    return out.some((l) => out.some((m) => m.o - l.o >= 16 && m.o - l.o <= 52 && Math.abs(l.t0 - m.t0) <= 40 && Math.abs(l.t1 - m.t1) <= 40));
  };
  /** 骨組みから読んだ壁: 両側に別の壁が並ぶ（外壁ではない）所の 2.8m を超える隙間は、家具・カウンターの縁や床の見切りの線（窓・戸ではない） */
  const furnitureGap = (ax: Axis, gs: number, ge: number): boolean => {
    if (!O.fillWalls || ge - gs <= 2800) return false;
    const beside = (sg: 1 | -1) =>
      axes.some((a) => a.g === ax.g && (a.o - ax.o) * sg > 800 && [...a.pieces, ...a.openings].reduce((n, q) => n + Math.max(0, Math.min(q.t1, ge) - Math.max(q.t0, gs)), 0) > (ge - gs) * 0.3);
    return beside(1) && beside(-1);
  };
  /** 隙間 [gs,ge] が、骨組みの間に戸の板が描かれていた間口か */
  const panelHere = (ax: Axis, gs: number, ge: number): boolean => {
    const { u, n } = groups[ax.g];
    return (O.panels ?? []).some((p) => {
      const [ta, tb] = [p.a.x * u.x + p.a.y * u.y, p.b.x * u.x + p.b.y * u.y];
      return Math.abs(p.a.x * n.x + p.a.y * n.y - ax.o) <= 25 && Math.abs(p.b.x * n.x + p.b.y * n.y - ax.o) <= 25 && Math.abs(Math.min(ta, tb) - gs) <= 150 && Math.abs(Math.max(ta, tb) - ge) <= 150;
    });
  };
  /** 戸袋と開口に分けた引込み戸 */
  const split: DetectedOpening[] = [];
  /** 隙間 [gs,ge] の片端から続く破線（引き込んだ戸の隠れ線）と、その反対側にある戸の線。at = 戸袋と開口の境 */
  const gapPocket = (g: number, o: number, d: number, gs: number, ge: number): { side: 1 | -1; at: number; sSign: number } | null => {
    const gap = ge - gs;
    for (const tr of trains[g]) {
      const off = tr.o - o;
      if (Math.abs(off) > d / 2 - 8 || tr.t0 < gs - 60 || tr.t1 > ge + 60) continue;
      const len = tr.t1 - tr.t0;
      if (len < gap * 0.3 || len > gap * 0.62) continue;
      const side: 1 | -1 = tr.t0 - gs < ge - tr.t1 ? -1 : 1;
      if ((side < 0 ? tr.t0 - gs : ge - tr.t1) > 140) continue;
      // 戸の線: 破線の無い側に収まり、そちらの端まで届く線（位置の違う 2 本）
      const leaf = lines[g].filter(
        (l) => Math.abs(l.o - o) < d / 2 - 5 && l.t0 > gs - 60 && l.t1 < ge + 60 && l.t1 - l.t0 >= 400 && (side < 0 ? ge - l.t1 <= 140 && l.t0 >= tr.t1 - 150 : l.t0 - gs <= 140 && l.t1 <= tr.t0 + 150),
      );
      if (new Set(leaf.map((l) => Math.round(l.o / 4))).size < 2) continue;
      const at = side < 0 ? Math.min(...leaf.map((l) => l.t0)) : Math.max(...leaf.map((l) => l.t1));
      return { side, at, sSign: Math.sign(Math.round(off)) };
    }
    return null;
  };
  // 間仕切り壁が取り付く所をはさんで窓が 2 つ並ぶ外壁: 内側の面の線は、取り付く壁の厚みぶんだけ切れるので壁片が無く、両側の窓が 1 つの広い窓につながる。
  // サッシの線が切れていて、直交する壁がちょうどそこに来ていれば、その間は壁。元に戻す切り替え: globalThis.__NO_TEE_POST
  if (!(globalThis as { __NO_TEE_POST?: boolean }).__NO_TEE_POST)
    for (const ax of axes) {
      const grp = groups[ax.g];
      const iv = mergeIntervals(infills.filter((f) => f.g === ax.g && Math.abs(f.o - ax.o) < 20).map((f) => [f.t0, f.t1] as [number, number]));
      for (let k = 0; k + 1 < iv.length; k++) {
        const [a, b] = [iv[k][1], iv[k + 1][0]];
        if (b - a < 60 || b - a > joinGap || [...ax.pieces, ...ax.openings].some((q) => q.t0 < b - 10 && q.t1 > a + 10)) continue;
        const m = { x: grp.u.x * ((a + b) / 2) + grp.n.x * ax.o, y: grp.u.y * ((a + b) / 2) + grp.n.y * ax.o };
        const tee = axes.some((q) => {
          const gq = groups[q.g];
          if (Math.abs(gq.u.x * grp.u.x + gq.u.y * grp.u.y) > 0.2 || Math.abs(m.x * gq.n.x + m.y * gq.n.y - q.o) > 40 || Math.abs(q.d - (b - a)) > 40) return false;
          const t = m.x * gq.u.x + m.y * gq.u.y;
          return q.pieces.some((p) => p.t1 - p.t0 >= 300 && (Math.abs(p.t0 - t) <= ax.d + 40 || Math.abs(p.t1 - t) <= ax.d + 40 || (p.t0 < t && p.t1 > t)));
        });
        if (tee) ax.pieces.push({ g: ax.g, o: ax.o, d: ax.d, t0: a, t1: b });
      }
    }
  // 芯の上へ寄せたサッシは、そのまま窓（戸の弧が読めた所は戸のまま）
  for (const w of sashAt) {
    const ax = axes.find((a) => a.g === w.g && Math.abs(a.o - w.o) <= 25 && a.pieces.some((p) => p.t1 > w.t0 - 120 && p.t0 < w.t1 + 120));
    if (!ax || ax.openings.some((q) => q.t0 < w.t1 - 20 && q.t1 > w.t0 + 20)) continue;
    ax.pieces = ax.pieces.flatMap((p) => subtractIntervals([p.t0, p.t1], [[w.t0, w.t1]]).filter(([a, b]) => b - a >= 20).map(([a, b]) => ({ ...p, t0: a, t1: b })));
    const op: DetectedOpening = { g: ax.g, o: ax.o, d: ax.d, t0: w.t0, t1: w.t1, kind: 'window', confidence: 0.85 };
    ax.openings.push(op);
    openings.push(op);
  }
  // ---- 壁片間の隙間の分類 ----
  for (const ax of axes) {
    const occ = [...ax.pieces.map((p) => ({ t0: p.t0, t1: p.t1, op: false })), ...ax.openings.map((p) => ({ t0: p.t0, t1: p.t1, op: true }))].sort(
      (a, b) => a.t0 - b.t0,
    );
    for (let k = 0; k + 1 < occ.length; k++) {
      const gs = occ[k].t1;
      const ge = occ[k + 1].t0;
      const gap = ge - gs;
      if (gap < 250 || gap > 6000) continue;
      // 両側が柱の塗り（壁厚の正方形）だけで、2m を超えて離れている隙間は開口ではない。窓と窓の間の柱と直交する壁の柱が
      // 並ぶと、その間が「隙間＝引戸」に分類されて部屋を横切る壁が生まれていた（事例01 2 階の洋室 5.3 帖がベッドの所で 2 つに割れた）
      const isPost = (q: { t0: number; t1: number; op: boolean }) => !q.op && q.t1 - q.t0 <= ax.d * 1.3;
      const op = classifyGap(ax.g, ax.o, ax.d, gs, ge, groups[ax.g], lines[ax.g], infills, isPost(occ[k]) && isPost(occ[k + 1]), O.fillWalls ? 60 : undefined);
      if (panelHere(ax, gs, ge)) {
        op.kind = 'window';
        op.confidence = 0.85;
        ax.openings.push(op);
        openings.push(op);
        continue;
      }
      if (op.kind === 'window' && furnitureGap(ax, gs, ge)) continue;
      // 仕上げと下地を重ねて太線で描く図面では、壁は太線・窓と戸は中に線がある。壁厚の幅に細線 2 本だけが通り、中に何も無い所は、
      // 上に壁か梁があるだけの通り抜け（戸の無い開口）。切り替え: globalThis.__NO_LINTEL_GAP
      if (op.kind === 'window' && (layeredStyle || O.fillWalls) && !(globalThis as { __NO_LINTEL_GAP?: boolean }).__NO_LINTEL_GAP && emptyBand(ax.g, ax.o, ax.d, gs, ge) && !slidesHere(ax, gs, ge)) {
        if (gap > 2800 || occ[k].op || occ[k + 1].op) continue;
        op.kind = 'open';
        op.confidence = 0.5;
        ax.openings.push(op);
        openings.push(op);
        continue;
      }
      if ((globalThis as any).__WALLDBG) console.log('GAP', Math.round(ax.o), Math.round(gs), Math.round(ge), op.kind, 'opEnds', occ[k].op, occ[k + 1].op, 'joined', endJoined(ax, gs), endJoined(ax, ge));
      // 引込み戸: 隙間の片側だけに戸の隠れ線（破線）がある所は、戸を引き込む壁（戸袋）。開口は残りの側だけ。切り替え: globalThis.__NO_DASH_POCKET
      if (op.kind === 'window' && gap >= 900 && gap <= 4600 && !(globalThis as { __NO_DASH_POCKET?: boolean }).__NO_DASH_POCKET) {
        const pk = gapPocket(ax.g, ax.o, ax.d, gs, ge);
        if (pk) {
          op.t0 = pk.side < 0 ? pk.at : gs;
          op.t1 = pk.side < 0 ? ge : pk.at;
          const piece = { g: ax.g, o: ax.o, d: ax.d, t0: pk.side < 0 ? gs : pk.at, t1: pk.side < 0 ? pk.at : ge };
          ax.pieces.push(piece);
          pockets.push({ g: ax.g, o: ax.o, t0: piece.t0, t1: piece.t1, sSign: pk.sSign });
          split.push(op);
        }
      }
      // 住宅の窓は最大でも 4.5m 程度。それより広い隙間は別の図（隣の階の図面・屋根の斜線など）
      if (op.kind === 'window' && gap > 4600) continue;
      if (op.kind === 'open' && slidesHere(ax, gs, ge)) {
        op.kind = 'window';
        op.confidence = 0.7;
      }
      if (op.kind === 'open') {
        // 壁の途中の開口（両端が自由端）の場合のみ開口とみなす。廊下の通り抜けは開口にしない
        if (occ[k].op || occ[k + 1].op) continue;
        // 骨組みから読んだ壁では、柱 1 本だけの間は通り抜け（部屋の中の独立柱・通り芯の並び）
        if (O.fillWalls && (gap > 1900 || isPost(occ[k]) || isPost(occ[k + 1]))) continue;
        // 両端が別の壁に接する隙間は廊下の通り抜け。片端だけ接する隙間は、扉の幅までなら出入口とみなす
        // （壁の端と直交壁の交点の間の 800mm 程度の切れ目を無視すると、外壁に穴が開いたまま 3D になる）
        const jA = endJoined(ax, gs);
        const jB = endJoined(ax, ge);
        if (jA && jB) continue;
        if ((jA || jB) && gap > 1100) continue;
        if (gap > 2800) continue;
      }
      ax.openings.push(op);
      openings.push(op);
    }
    // 壁の端と直交する壁の間の隙間（吹抜のガラス壁・玄関横の大きな窓など）: 窓の描き方（サッシの平行線）なら窓。
    // 壁片同士の隙間ではないため上の分類に掛からず、壁が途切れて見えていた
    if (occ.length) {
      const grp = groups[ax.g];
      for (const side of [-1, 1] as const) {
        const tEnd = side < 0 ? occ[0].t0 : occ[occ.length - 1].t1;
        let tCross: number | null = null;
        for (const b of axes) {
          if (b.g === ax.g) continue;
          const gb = groups[b.g];
          const dot = grp.u.x * gb.n.x + grp.u.y * gb.n.y;
          if (Math.abs(dot) < 0.7) continue;
          // この軸の線が b の軸と交わる位置 t と、b の軸上での位置 tb
          const t = (b.o - ax.o * (grp.n.x * gb.n.x + grp.n.y * gb.n.y)) / dot;
          const gapHere = (t - tEnd) * side;
          if (gapHere < 250 || gapHere > 4600) continue;
          const P = { x: grp.u.x * t + grp.n.x * ax.o, y: grp.u.y * t + grp.n.y * ax.o };
          const tb = P.x * gb.u.x + P.y * gb.u.y;
          if (!b.pieces.some((p) => tb > p.t0 - b.d / 2 - 40 && tb < p.t1 + b.d / 2 + 40)) continue;
          if (tCross === null || Math.abs(t - tEnd) < Math.abs(tCross - tEnd)) tCross = t;
        }
        if (tCross === null) continue;
        const gs = side < 0 ? tCross : tEnd;
        const ge = side < 0 ? tEnd : tCross;
        if (ax.openings.some((o) => o.t0 < ge && o.t1 > gs)) continue;
        const op = classifyGap(ax.g, ax.o, ax.d, gs, ge, grp, lines[ax.g], infills, false, O.fillWalls ? 60 : undefined);
        if (panelHere(ax, gs, ge)) {
          op.kind = 'window';
          op.confidence = 0.85;
          ax.openings.push(op);
          openings.push(op);
          continue;
        }
        if (op.kind !== 'window' || op.confidence < 0.7) continue;
        if (furnitureGap(ax, gs, ge)) continue;
        // 中に何も無い細線 2 本だけの所は、上に梁・下がり壁があるだけ（上の隙間の分類と同じ）
        if ((layeredStyle || O.fillWalls) && !(globalThis as { __NO_LINTEL_GAP?: boolean }).__NO_LINTEL_GAP && emptyBand(ax.g, ax.o, ax.d, gs, ge)) {
          if (ge - gs > 2800) continue;
          op.kind = 'open';
          op.confidence = 0.5;
        }
        // 帯の中の線だけが根拠の「窓」（確信度 0.7）は、線の通っている範囲まで。線が 1 本も無い端（60cm 以上）は壁でも窓でもない
        // （階段の中の手すりの線を、となりの壁の続きの「窓の壁」と読み、その手前の何も描かれていない通路まで壁でふさいでいた）
        if (op.confidence <= 0.7 && !(globalThis as { __NO_GAP_TRIM?: boolean }).__NO_GAP_TRIM) {
          const tr = trimGapToLines(lines[ax.g], ax.o, ax.d, gs, ge);
          if (!tr) continue;
          if (tr[0] > gs + 1 || tr[1] < ge - 1) {
            op.trimmed = true;
            // 縮めた長さで覚える（図の位置合わせで t がずれても使える）
            op.cutBack = [tr[0] - gs, ge - tr[1]];
          }
          op.t0 = tr[0];
          op.t1 = tr[1];
        }
        ax.openings.push(op);
        openings.push(op);
      }
    }
    // 端部の infill（角窓など）
    for (const f of infills) {
      if (f.g !== ax.g || Math.abs(f.o - ax.o) > 20) continue;
      if (ax.openings.some((o) => f.t0 < o.t1 && f.t1 > o.t0)) continue;
      if (ax.pieces.some((p) => f.t0 >= p.t0 - 5 && f.t1 <= p.t1 + 5)) continue;
      const op: DetectedOpening = { g: ax.g, o: ax.o, d: ax.d, t0: f.t0, t1: f.t1, kind: 'window', confidence: 0.6 };
      ax.openings.push(op);
      openings.push(op);
    }
  }

  // 戸の枠: 弧の半径は戸の板の幅で、壁の切れ目はその両脇の枠・戸当たりのぶん（片側 12cm まで）広い。残った細いすき間は
  // 通り抜けられる所ではなく枠なので、戸の開口を壁の端まで広げる（すき間から部屋がつながり、隣の部屋と 1 つになっていた）。
  // 隣が 10cm に満たない方立（となりは窓・別の戸）のときは、そのままにする。元に戻す切り替え: globalThis.__NO_DOOR_FRAME_FILL
  if (passMarks.length && !(globalThis as { __NO_DOOR_FRAME_FILL?: boolean }).__NO_DOOR_FRAME_FILL)
    for (const ax of axes)
      for (const op of ax.openings) {
        if (op.kind !== 'door') continue;
        const before = ax.pieces.filter((p) => p.t1 <= op.t0 + 5).sort((p, q) => q.t1 - p.t1)[0];
        const after = ax.pieces.filter((p) => p.t0 >= op.t1 - 5).sort((p, q) => p.t0 - q.t0)[0];
        const free = (a: number, b: number) => !ax.openings.some((q) => q !== op && q.t0 < b && q.t1 > a);
        const g0 = before ? op.t0 - before.t1 : 0;
        const g1 = after ? after.t0 - op.t1 : 0;
        if (before && g0 >= 2 && g0 <= 125 && before.t1 - before.t0 >= 100 && free(before.t1, op.t0)) op.t0 = before.t1;
        if (after && g1 >= 2 && g1 <= 125 && after.t1 - after.t0 >= 100 && free(op.t1, after.t0)) op.t1 = after.t0;
      }

  const finalPieces: WallPiece[] = [];
  for (const ax of axes) for (const p of ax.pieces) finalPieces.push({ ...p, o: ax.o, d: ax.d });
  for (const op of openings) {
    const ax = axes.find((a) => a.openings.includes(op));
    if (ax) {
      op.o = ax.o;
      op.d = ax.d;
    }
  }
  // 同じ壁の同じ所に重なった窓の候補は 1 つにする（事例03 3 階: 東の窓が二重になっていた）
  if (!(globalThis as { __NO_OPENING_DEDUPE?: boolean }).__NO_OPENING_DEDUPE) {
    const drop = duplicateWindowCandidates(openings);
    if (drop.size) {
      for (const ax of axes) ax.openings = ax.openings.filter((o) => !drop.has(o));
      for (let i = openings.length - 1; i >= 0; i--) if (drop.has(openings[i])) openings.splice(i, 1);
    }
  }
  // 戸袋と開口に分けた引込み戸と同じ所を、となりの軸（下地の線の組と仕上げの線の組で、芯が数 mm ずれる）でも 1 つの長い開口と読んだものは落とす
  for (const sp of split) {
    const dup = openings.filter((q) => q !== sp && q.kind === 'window' && q.g === sp.g && Math.abs(q.o - sp.o) <= 20 && q.t0 <= sp.t0 + 60 && q.t1 >= sp.t1 - 60);
    for (const q of dup) {
      openings.splice(openings.indexOf(q), 1);
      for (const ax of axes) ax.openings = ax.openings.filter((o) => o !== q);
    }
  }
  // 引込み戸: 開口のすぐ隣に戸袋（白抜きの溝・隠れ線の点線）が戸の幅の半分以上あれば、引き込む側と戸の面を付ける
  for (const op of openings) {
    if (op.kind !== 'window') continue;
    const w = op.t1 - op.t0;
    const pk = pockets.find(
      (q) => q.g === op.g && Math.abs(q.o - op.o) <= 20 && q.t1 - q.t0 >= w * 0.4 && (Math.abs(q.t0 - op.t1) <= 60 || Math.abs(q.t1 - op.t0) <= 60),
    );
    if (!pk) continue;
    op.pocketSide = Math.abs(pk.t0 - op.t1) <= 60 ? 1 : -1;
    if (pk.sSign && op.swingSign == null) op.swingSign = pk.sSign > 0 ? 1 : -1;
  }
  // 開口の中を通る線（建具の線）の位置の数
  for (const op of openings) {
    if (op.kind !== 'window') continue;
    const w = op.t1 - op.t0;
    const offs = new Set<number>();
    const own = new Set<number>();
    for (const l of lines[op.g]) {
      const off = l.o - op.o;
      if (Math.abs(off) > op.d / 2 - 8) continue;
      if (Math.min(l.t1, op.t1) - Math.max(l.t0, op.t0) < Math.min(200, w * 0.3)) continue;
      offs.add(Math.round(off / 4));
      // 開口の内に収まる線だけ（開口の外へ長く続く線は、床の塗りの縁・面積を拾う領域の線で、建具の線ではない）。
      // 壁の面の線は数えない: 壁の芯が数 mm ずれて読めていると、面の線が「両面より内側」に入ることがあるので、面から 14mm 以上内側の線だけ
      if (l.t0 > op.t0 - 150 && l.t1 < op.t1 + 150 && Math.abs(off) <= op.d / 2 - 14) own.add(Math.round(off / 4));
    }
    op.inner = offs.size;
    op.sash = own.size;
    // 開口の端から 15cm の区間に、壁の色の塗りの輪郭が（どちらかの面で）半分以上通っているか
    const touch = (a: number, b: number) => [-1, 1].some((sd) => wallFillCover(op.g, op.o + (sd * op.d) / 2, a, b) >= (b - a) * 0.5);
    op.filledEnd = touch(op.t0 - 150, op.t0) || touch(op.t1, op.t1 + 150);
  }
  let heavyLen = 0;
  for (const ls of lines) for (const l of ls) if (l.heavy && !l.fill) heavyLen += l.t1 - l.t0;
  const pairedLen = finalPieces.reduce((s0, q) => s0 + 2 * (q.t1 - q.t0), 0);
  const heavyPairedFrac = heavyT == null || heavyLen <= 0 ? 1 : Math.min(1, pairedLen / heavyLen);
  // 壁の上の白抜き（全幅で 25cm 以上）のうち、開口として読めなかった所
  const maskMissed: Vec2[] = [];
  if (maskStyle) {
    for (const poly of masks) {
      for (const ax of axes) {
        if (!ax.pieces.length && !ax.openings.length) continue;
        const spans = maskSpans(poly, groups[ax.g], ax.o, ax.d);
        if (!spans.length) continue;
        const fullThr = Math.max(0.5, Math.min(0.75, Math.max(...spans.map((sp) => sp.cover))));
        // 軸の壁・開口の並びの外（図面の別の所の白抜き）は数えない
        const a0 = Math.min(...ax.pieces.map((p) => p.t0), ...ax.openings.map((o) => o.t0));
        const a1 = Math.max(...ax.pieces.map((p) => p.t1), ...ax.openings.map((o) => o.t1));
        for (const sp of spans) {
          if (sp.cover < fullThr || sp.t1 - sp.t0 < 250) continue;
          if (sp.t1 < a0 - 50 || sp.t0 > a1 + 50) continue;
          // 開き戸は自分の軸を持つことがあるので、同じ向きで帯が重なる開口をすべて見る
          const near = openings.filter((o) => o.g === ax.g && Math.abs(o.o - ax.o) <= ax.d / 2 + o.d / 2 + 20);
          const got = intervalsLength(mergeIntervals(near.map((o) => [Math.max(sp.t0, o.t0), Math.min(sp.t1, o.t1)] as [number, number]).filter(([a, b]) => b > a)));
          if (got >= (sp.t1 - sp.t0) * 0.5) continue;
          const grp = groups[ax.g];
          const tm = (sp.t0 + sp.t1) / 2;
          maskMissed.push({ x: grp.u.x * tm + grp.n.x * ax.o, y: grp.u.y * tm + grp.n.y * ax.o });
        }
      }
    }
  }
  // 壁の色の塗りが開口の区間をそのまま通り抜けている「窓」は、窓ではなく壁（柱と柱の間の壁の面の線を、サッシの線と読んだもの）
  for (const op of fillThroughWindows(groups, openings, allSegs, masks)) {
    openings.splice(openings.indexOf(op), 1);
    finalPieces.push({ g: op.g, o: op.o, d: op.d, t0: op.t0, t1: op.t1 });
  }
  // 手描き風に揺れた太い線が壁の両面に通っている「通り抜け」は、壁
  for (const op of heavyFacedGaps(groups, openings, allSegs, heavyT)) {
    openings.splice(openings.indexOf(op), 1);
    finalPieces.push({ g: op.g, o: op.o, d: op.d, t0: op.t0, t1: op.t1 });
  }
  // 壁の脇に描いた閉まった引戸（板の四角＋引き込み先の破線）
  placeOutsetDoors(groups, finalPieces, openings, allSegs);
  // 方立で分かれた連窓は 1 つの窓（mullionJoin.ts）
  joinMullioned(openings, finalPieces);
  // 柱 1 本を挟んで並ぶ 2 つの窓（連窓）を、1 つの広い窓に読んでいれば分ける
  for (const { op, p, q } of mullionPosts(groups, openings, allSegs)) {
    openings.push({ ...op, t0: q });
    finalPieces.push({ g: op.g, o: op.o, d: op.d, t0: p, t1: q });
    op.t1 = p;
  }
  // 外壁の外側に重ねて描いた帯（ふかし）は壁を 2 枚にせず、窓だけを通り芯の壁へ移す
  const folded = (globalThis as { __NO_SKIN_FOLD?: boolean }).__NO_SKIN_FOLD ? { pieces: finalPieces, openings, skins: [] } : foldSkinLayers(groups, finalPieces, openings);
  return { groups, pieces: folded.pieces, openings: folded.openings, thicknessPeaks: peaks, heavyThreshold: heavyT, heavyPairedFrac, ...(maskStyle ? { maskStyle, maskMissed } : {}), ...(folded.skins.length ? { skinBands: folded.skins } : {}) };
}

/**
 * 開口の区間（両端の先 40mm まで）の両面が、塗りの輪郭（1 本ずつは開口より短くてよい）で切れ目なく覆われているか。
 * 直交する壁が取り付く所は、取り付く側の面だけ輪郭が壁の厚みぶん切れる: 片方の面の 200mm までの切れ目は、反対の面が続いていれば数えない
 */
function facesCovered(fills: Seg[], grp: AngleGroup, op: { o: number; d: number; t0: number; t1: number }): boolean {
  const from = op.t0 - 40;
  const to = op.t1 + 40;
  const gapsOf = (face: number): [number, number][] => {
    const ivs: [number, number][] = [];
    for (const sg of fills) {
      const oa = sg.a.x * grp.n.x + sg.a.y * grp.n.y - op.o - face;
      const ob = sg.b.x * grp.n.x + sg.b.y * grp.n.y - op.o - face;
      if (Math.abs(oa) > 15 || Math.abs(ob) > 15) continue;
      const ta = sg.a.x * grp.u.x + sg.a.y * grp.u.y;
      const tb = sg.b.x * grp.u.x + sg.b.y * grp.u.y;
      ivs.push([Math.min(ta, tb), Math.max(ta, tb)]);
    }
    ivs.sort((a, b) => a[0] - b[0]);
    const gaps: [number, number][] = [];
    let cur = from;
    for (const [a, b] of ivs) {
      if (b <= cur) continue;
      if (a >= to) break;
      if (a > cur + 20) gaps.push([cur, a]);
      cur = Math.max(cur, b);
    }
    if (cur < to) gaps.push([cur, to]);
    return gaps;
  };
  const ga = gapsOf(op.d / 2);
  const gb = gapsOf(-op.d / 2);
  return [...ga, ...gb].every(([a, b]) => b - a <= 200) && ga.every(([a, b]) => gb.every(([c, d]) => d <= a || c >= b));
}

/**
 * 壁の色の塗りが、開口の区間をそのまま通り抜けている「窓」。
 *
 * 壁を 1 本の長い塗り（灰色の帯）で描き、その上に柱の四角と、柱と柱の間の壁の面の線を重ねた図面がある（地下の車庫の、土に面した壁）。
 * 柱の四角だけが壁片になり、柱と柱の間の 2 本の面の線がサッシの線に見えて、壁のままの区間が「窓」になっていた
 * （地下の車庫の奥の壁に高窓 2 つ。図面では端から端まで灰色の壁）。
 *
 * 見分け: サッシの線（開口の内に収まる線）が 1 本も無く、同じ色（白でない）の塗りの輪郭が、壁の両面（芯から ±厚み/2）それぞれにあり、どちらも開口の両端より先（40mm 以上）まで
 * 1 本で続いていること。塗りの壁に開けた窓は、塗りが窓の所で切れる（輪郭が開口の端で終わる）か、白い塗りを重ねて抜いてある（masks）ので当たらない
 */
export function fillThroughWindows(groups: AngleGroup[], openings: DetectedOpening[], segs: Seg[], masks: Vec2[][] = []): DetectedOpening[] {
  if ((globalThis as { __NO_FILL_THROUGH?: boolean }).__NO_FILL_THROUGH) return [];
  // サッシの線（開口の内に収まる線）のある窓は見ない: 壁の塗りを切らずに、塗りの上へサッシを描く図面がある
  const wins = openings.filter((o) => o.kind === 'window' && o.sash === 0);
  if (!wins.length) return [];
  const dark = (c?: string) => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c ?? '');
    return !!m && Math.max(parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)) < 0xd0;
  };
  const fills = segs.filter((sg) => sg.source === 'fill' && dark(sg.color) && Math.hypot(sg.a.x - sg.b.x, sg.a.y - sg.b.y) >= 700);
  if (!fills.length) return [];
  // 1 本の壁の塗りが、柱の四角の所で分かれて描かれている図面もある: 同じ面の上の塗りの輪郭をつないで見る（すき間は 20mm まで）
  const chained = !(globalThis as { __NO_FILL_CHAIN?: boolean }).__NO_FILL_CHAIN;
  const faceFills = chained ? segs.filter((sg) => sg.source === 'fill' && dark(sg.color) && Math.hypot(sg.a.x - sg.b.x, sg.a.y - sg.b.y) >= 40) : [];
  const out: DetectedOpening[] = [];
  for (const op of wins) {
    const grp = groups[op.g];
    if (!grp) continue;
    // 開口の区間に白い塗り（抜き）が掛かっていれば、塗りの下の壁を抜いた窓
    const mid = { x: grp.u.x * ((op.t0 + op.t1) / 2) + grp.n.x * op.o, y: grp.u.y * ((op.t0 + op.t1) / 2) + grp.n.y * op.o };
    if (masks.some((poly) => pointInPolygon(mid, poly))) continue;
    const sides = new Map<string, Set<number>>();
    for (const sg of fills) {
      const ta = sg.a.x * grp.u.x + sg.a.y * grp.u.y;
      const tb = sg.b.x * grp.u.x + sg.b.y * grp.u.y;
      const oa = sg.a.x * grp.n.x + sg.a.y * grp.n.y - op.o;
      const ob = sg.b.x * grp.n.x + sg.b.y * grp.n.y - op.o;
      if (Math.min(ta, tb) > op.t0 - 40 || Math.max(ta, tb) < op.t1 + 40) continue;
      // 開口の区間での、芯からの距離（塗りの輪郭は壁の向きとわずかに振れていることがある）
      const at = (t: number) => oa + ((ob - oa) * (t - ta)) / (tb - ta || 1);
      const o0 = at(op.t0);
      const o1 = at(op.t1);
      for (const side of [1, -1]) {
        const face = (side * op.d) / 2;
        if (Math.abs(o0 - face) <= 15 && Math.abs(o1 - face) <= 15) {
          if (!sides.has(sg.color!)) sides.set(sg.color!, new Set());
          sides.get(sg.color!)!.add(side);
        }
      }
    }
    if ([...sides.values()].some((v) => v.size === 2)) out.push(op);
    else if (chained && op.t1 - op.t0 >= 600 && facesCovered(faceFills, grp, op)) out.push(op);
  }
  return out;
}

/**
 * 壁の両面に、壁の太さの線が途切れずに通っている「通り抜け」（中には何も描かれていない）= 壁。
 *
 * 手描き風の図面は、壁の線がわずかに折れ曲がっていて平行な組として拾えず、柱と柱の間が通り抜けになり、外まわりでは窓に変わっていた。
 * 線の太さで壁を見分けられる図面（heavy > 0）だけを見る。元に戻す切り替え: globalThis.__NO_HEAVY_FACES
 */
export function heavyFacedGaps(groups: AngleGroup[], openings: DetectedOpening[], segs: Seg[], heavy: number | null): DetectedOpening[] {
  if ((globalThis as { __NO_HEAVY_FACES?: boolean }).__NO_HEAVY_FACES || !heavy) return [];
  const out: DetectedOpening[] = [];
  for (const op of openings) {
    const grp = groups[op.g];
    // 壁と壁の間の線から「窓」と読んだ短い区間（柱と間柱の間）も、両面に壁の太さの線が通れば壁。中の線は間柱・通り芯・断熱材の線なので数えない。
    // 半間（455mm）まで。それより広いと、壁と同じ太さの線で枠を描いた引戸（830mm 前後）まで壁にしてしまう（切り替え: globalThis.__NO_HEAVY_WINDOW）
    const stud = op.kind === 'window' && op.confidence >= 0.8 && op.t1 - op.t0 <= 500 && !(globalThis as { __NO_HEAVY_WINDOW?: boolean }).__NO_HEAVY_WINDOW;
    if (!grp || (op.kind !== 'open' && !stud) || op.t1 - op.t0 < (stud ? 200 : 300)) continue;
    const half = op.d / 2;
    const faces: [[number, number][], [number, number][]] = [[], []];
    let inside = 0;
    for (const sg of segs) {
      if (sg.source === 'fill' || sg.dashed) continue;
      const ta = sg.a.x * grp.u.x + sg.a.y * grp.u.y;
      const tb = sg.b.x * grp.u.x + sg.b.y * grp.u.y;
      const lap = Math.min(op.t1, Math.max(ta, tb)) - Math.max(op.t0, Math.min(ta, tb));
      if (lap <= 0) continue;
      const oa = sg.a.x * grp.n.x + sg.a.y * grp.n.y - op.o;
      const ob = sg.b.x * grp.n.x + sg.b.y * grp.n.y - op.o;
      if (Math.abs(oa - ob) > Math.abs(ta - tb) * 0.25) continue;
      const m = (oa + ob) / 2;
      if (Math.abs(m) <= half * 0.4) inside += lap;
      else if (sg.width >= heavy && Math.abs(Math.abs(m) - half) <= op.d * 0.35) faces[m < 0 ? 0 : 1].push([Math.min(ta, tb), Math.max(ta, tb)]);
    }
    if (!stud && inside > (op.t1 - op.t0) * 0.1) continue;
    const through = faces.every((iv) => {
      iv.sort((a, b) => a[0] - b[0]);
      let at = op.t0;
      let holes = 0;
      for (const [x, y] of iv) {
        if (x > at) holes += x - at;
        at = Math.max(at, y);
      }
      return holes + Math.max(0, op.t1 - at) <= Math.max(60, (op.t1 - op.t0) * 0.08);
    });
    if (through) out.push(op);
  }
  return out;
}

/**
 * 1 つに読んだ広い窓の中に描かれた、柱（方立）の四角。
 *
 * 柱 1 本を挟んで窓を 2 つ並べると、柱の壁片が短すぎて落ち、両側の窓がつながって 1 つの広い窓になる。
 * 見分け（形の決まり）: 壁の厚みを渡る線が 60〜260mm あけて 2 本あり、その間は壁の両面の線でふさがれ（四角）、
 * 両側に続いているガラスの線（壁の厚みの内側の線）が、四角の中では途切れている。
 * 引違い窓の召し合わせは、ガラスの線がそこで重なる（途切れない）ので当たらない。元に戻す切り替え: globalThis.__NO_MULLION
 */
export function mullionPosts(groups: AngleGroup[], openings: DetectedOpening[], segs: Seg[]): { op: DetectedOpening; p: number; q: number }[] {
  if ((globalThis as { __NO_MULLION?: boolean }).__NO_MULLION) return [];
  const END = 350;
  const out: { op: DetectedOpening; p: number; q: number }[] = [];
  const cover = (iv: [number, number][], a: number, b: number) => {
    let n = 0;
    let at = a;
    for (const [x, y] of iv) {
      const lo = Math.max(x, at);
      const hi = Math.min(y, b);
      if (hi > lo) {
        n += hi - lo;
        at = hi;
      }
    }
    return b > a ? n / (b - a) : 0;
  };
  for (const op of openings) {
    const grp = groups[op.g];
    if (!grp || op.kind !== 'window' || op.t1 - op.t0 < 2 * END + 60) continue;
    const half = op.d / 2;
    const cross: number[] = [];
    const inner: [number, number][] = [];
    const faces: [[number, number][], [number, number][]] = [[], []];
    for (const sg of segs) {
      if (sg.source === 'fill' || sg.dashed) continue;
      const ta = sg.a.x * grp.u.x + sg.a.y * grp.u.y;
      const tb = sg.b.x * grp.u.x + sg.b.y * grp.u.y;
      if (Math.max(ta, tb) < op.t0 || Math.min(ta, tb) > op.t1) continue;
      const oa = sg.a.x * grp.n.x + sg.a.y * grp.n.y - op.o;
      const ob = sg.b.x * grp.n.x + sg.b.y * grp.n.y - op.o;
      if (Math.min(Math.abs(oa), Math.abs(ob)) > half + 40 || Math.max(Math.abs(oa), Math.abs(ob)) > op.d * 2) continue;
      const dt = Math.abs(ta - tb);
      const dn = Math.abs(oa - ob);
      if (dt < dn * 0.3) {
        // 壁の厚みを渡る線（壁より長く突き抜ける線は、寸法の補助線・通り芯）
        if (dn <= op.d * 1.6 && Math.min(half, Math.max(oa, ob)) - Math.max(-half, Math.min(oa, ob)) >= op.d * 0.65) cross.push((ta + tb) / 2);
      } else if (dn < dt * 0.35) {
        const iv: [number, number] = [Math.min(ta, tb), Math.max(ta, tb)];
        const m = (oa + ob) / 2;
        if (Math.abs(m) < half - op.d * 0.22) inner.push(iv);
        else faces[m < 0 ? 0 : 1].push(iv);
      }
    }
    if (cross.length < 2) continue;
    cross.sort((a, b) => a - b);
    for (const iv of [inner, ...faces]) iv.sort((a, b) => a[0] - b[0]);
    let best: { p: number; q: number } | null = null;
    for (const p of cross) {
      if (p - op.t0 < END) continue;
      for (const q of cross) {
        if (q - p < 60 || q - p > 260 || op.t1 - q < END) continue;
        if (best && best.q - best.p >= q - p) continue;
        if (cover(inner, p + 8, q - 8) > 0.15 || faces.some((iv) => cover(iv, p, q) < 0.6)) continue;
        if (cover(inner, op.t0 + 60, p) < 0.7 || cover(inner, q, op.t1 - 60) < 0.7) continue;
        best = { p, q };
      }
    }
    if (best) out.push({ op, ...best });
  }
  return out;
}

/**
 * 外壁の外側に重ねて描いた帯（ふかし）をたたむ。
 *
 * 通り芯の壁（柱・間仕切りが取り付く帯）のすぐ外に、同じ厚みの帯をもう 1 枚ぴったり重ねて描き、窓の記号を外の帯にだけ
 * 置く図面がある（提案図: 2 階の 2 辺。寸法線は内側の帯の芯で引かれている）。そのまま読むと壁が 2 枚になって
 * 建物が帯の厚みだけ太り（上下階の階段がずれる）、窓は外の帯にだけ開いて部屋からは壁になる。
 * 外の帯は壁にせず、そこに描かれた開口を通り芯の壁の同じ位置に移す。
 *
 * 外の帯の見分け: 平行に接する（面の重なり・すき間が 10mm 以内）2 枚の帯のうち、直交する壁が 2 本以上
 * 反対側へ伸びているほうが通り芯の壁、直交する壁が 1 本も外へ伸びていないほうが外の帯。
 * どちらにも壁が取り付く（外壁の内側にもう 1 枚の壁を立てた二重壁・ずらして並べた厚い壁）ときは何もしない
 */
export function foldSkinLayers(groups: AngleGroup[], pieces: WallPiece[], openings: DetectedOpening[]): { pieces: WallPiece[]; openings: DetectedOpening[]; skins: { a: Vec2; b: Vec2; d: number }[] } {
  interface Layer {
    g: number;
    o: number;
    d: number;
    t0: number;
    t1: number;
    pieces: WallPiece[];
    openings: DetectedOpening[];
  }
  const layers: Layer[] = [];
  const layerOf = (g: number, o: number, d: number) => {
    let L = layers.find((q) => q.g === g && Math.abs(q.o - o) <= 3 && Math.abs(q.d - d) <= 6);
    if (!L) layers.push((L = { g, o, d, t0: Infinity, t1: -Infinity, pieces: [], openings: [] }));
    return L;
  };
  for (const p of pieces) {
    const L = layerOf(p.g, p.o, p.d);
    L.pieces.push(p);
    L.t0 = Math.min(L.t0, p.t0);
    L.t1 = Math.max(L.t1, p.t1);
  }
  for (const op of openings) {
    const L = layers.find((q) => q.g === op.g && Math.abs(q.o - op.o) <= 3);
    if (!L) continue;
    L.openings.push(op);
    L.t0 = Math.min(L.t0, op.t0);
    L.t1 = Math.max(L.t1, op.t1);
  }
  // 帯の「side 側」（法線の符号）へ 30cm 以上伸びている、直交する壁の数（a〜b の区間に取り付くもの）
  const reach = (L: Layer, side: 1 | -1, a: number, b: number): number => {
    const gu = groups[L.g].u;
    const gn = groups[L.g].n;
    const face = L.o + (side * L.d) / 2;
    let n = 0;
    const seen: number[] = [];
    for (const p of pieces) {
      if (p.g === L.g) continue;
      const h = groups[p.g];
      if (Math.abs(h.u.x * gu.x + h.u.y * gu.y) > 0.2) continue;
      const P = (t: number) => ({ x: h.u.x * t + h.n.x * p.o, y: h.u.y * t + h.n.y * p.o });
      const e0 = P(p.t0);
      const e1 = P(p.t1);
      const along = e0.x * gu.x + e0.y * gu.y;
      if (along < a - 60 || along > b + 60) continue;
      const s0 = (e0.x * gn.x + e0.y * gn.y - face) * side;
      const s1 = (e1.x * gn.x + e1.y * gn.y - face) * side;
      // 帯に届いていて（近いほうの端が面から 15cm 以内か帯の中）、遠いほうの端が 30cm 以上先
      if (Math.min(s0, s1) > 150 || Math.max(s0, s1) < 300) continue;
      if (seen.some((q) => Math.abs(q - along) < 60)) continue;
      seen.push(along);
      n++;
    }
    return n;
  };
  const skins = new Map<Layer, Layer>();
  for (const A of layers) {
    for (const B of layers) {
      if (A === B || A.g !== B.g || !A.pieces.length || !B.pieces.length) continue;
      // B が A の +n 側に接している
      const gap = B.o - B.d / 2 - (A.o + A.d / 2);
      if (gap < -10 || gap > 10) continue;
      if (Math.abs(A.d - B.d) > Math.max(12, A.d * 0.12)) continue;
      const a = Math.max(A.t0, B.t0);
      const b = Math.min(A.t1, B.t1);
      if (b - a < 1500 || b - a < Math.min(A.t1 - A.t0, B.t1 - B.t0) * 0.8) continue;
      const outA = reach(A, -1, a, b);
      const outB = reach(B, 1, a, b);
      // 通り芯の壁には直交する壁が 2 本以上取り付き、外の帯には 1 本も取り付かない
      if (outA >= 2 && outB === 0 && !skins.has(B) && !skins.has(A)) skins.set(B, A);
      else if (outB >= 2 && outA === 0 && !skins.has(A) && !skins.has(B)) skins.set(A, B);
    }
  }
  if (!skins.size) return { pieces, openings, skins: [] };
  let outPieces = pieces.slice();
  for (const [S, W] of skins) {
    // 外の帯の壁片は、通り芯の壁と並ぶ区間では壁にしない
    outPieces = outPieces.filter((p) => !(S.pieces.includes(p) && p.t0 >= W.t0 - 150 && p.t1 <= W.t1 + 150));
    for (const op of S.openings) {
      if (op.t1 <= W.t0 || op.t0 >= W.t1) continue;
      // 通り芯の壁の同じ所に、すでに開口があればそのまま（窓が両方の帯を抜いて描かれている）
      const had = W.openings.some((q) => Math.min(q.t1, op.t1) - Math.max(q.t0, op.t0) > (op.t1 - op.t0) * 0.5);
      op.o = W.o;
      op.d = W.d;
      if (had) {
        op.confidence = -1;
        continue;
      }
      op.skin = true;
      const next: WallPiece[] = [];
      for (const p of outPieces) {
        if (!W.pieces.includes(p) || p.t1 <= op.t0 || p.t0 >= op.t1) {
          next.push(p);
          continue;
        }
        const idx = W.pieces.indexOf(p);
        const parts: WallPiece[] = [];
        if (op.t0 - p.t0 >= 30) parts.push({ ...p, t1: op.t0 });
        if (p.t1 - op.t1 >= 30) parts.push({ ...p, t0: op.t1 });
        W.pieces.splice(idx, 1, ...parts);
        next.push(...parts);
      }
      outPieces = next;
    }
  }
  const bands = [...skins.keys()].map((S) => {
    const g = groups[S.g];
    const P = (t: number) => ({ x: g.u.x * t + g.n.x * S.o, y: g.u.y * t + g.n.y * S.o });
    return { a: P(S.t0), b: P(S.t1), d: S.d };
  });
  return { pieces: outPieces, openings: openings.filter((op) => op.confidence >= 0), skins: bands };
}

/** 円弧の外接円（中心・半径） */
export function circleOf(a: Vec2, b: Vec2, c: Vec2): { c: Vec2; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const ux = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const uy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { c: { x: ux, y: uy }, r: Math.hypot(a.x - ux, a.y - uy) };
}

function bez(a: Arc, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: u * u * u * a.p0.x + 3 * u * u * t * a.p1.x + 3 * u * t * t * a.p2.x + t * t * t * a.p3.x,
    y: u * u * u * a.p0.y + 3 * u * u * t * a.p1.y + 3 * u * t * t * a.p2.y + t * t * t * a.p3.y,
  };
}

/**
 * 円弧を短い直線の連なりで書き出す CAD（ARCHITREND など）向けに、折れ線から円弧を復元する。
 * 端点でつながる短い線を、同じ向きに少しずつ曲がる限りたどり、1 つの円に乗っていれば
 * 90°以下ずつのベジェ円弧にして返す（開き戸の軌跡の検出に使う）。
 */
export function polylineArcs(segs: Seg[], minR = 300, maxR = 1600): Arc[] {
  const cand = segs.filter((s) => !s.dashed && segLen(s) >= 3 && segLen(s) <= 260);
  const key = (p: Vec2) => `${Math.round(p.x / 3)},${Math.round(p.y / 3)}`;
  const at = new Map<string, number[]>();
  cand.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = key(p);
      if (!at.has(k)) at.set(k, []);
      at.get(k)!.push(i);
    }
  });
  const near = (p: Vec2) => {
    const out = new Set<number>();
    const kx = Math.round(p.x / 3);
    const ky = Math.round(p.y / 3);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const i of at.get(`${kx + dx},${ky + dy}`) ?? []) out.add(i);
    return [...out].filter((i) => Math.min(Math.hypot(cand[i].a.x - p.x, cand[i].a.y - p.y), Math.hypot(cand[i].b.x - p.x, cand[i].b.y - p.y)) < 4);
  };
  const used = new Uint8Array(cand.length);
  const out: Arc[] = [];
  const turn = (a: Vec2, b: Vec2, c: Vec2) => {
    const a1 = Math.atan2(b.y - a.y, b.x - a.x);
    let d = Math.atan2(c.y - b.y, c.x - b.x) - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
  };
  for (let i0 = 0; i0 < cand.length; i0++) {
    if (used[i0]) continue;
    used[i0] = 1;
    const pts: Vec2[] = [cand[i0].a, cand[i0].b];
    const w = cand[i0].width;
    // 両方向へ伸ばす
    for (const dir of [1, -1]) {
      if (dir === -1) pts.reverse();
      for (;;) {
        const end = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        // 交わる線がある頂点でも、いちばん滑らかにつながる線をたどる
        // 座標の丸めで 1 区間ごとの曲がりは揺れるので、直近 3 区間の合計で曲がる向きを見る
        let t0 = 0;
        for (let k = Math.max(1, pts.length - 4); k + 1 < pts.length; k++) t0 += turn(pts[k - 1], pts[k], pts[k + 1]);
        let best = -1;
        let bestNxt: Vec2 | null = null;
        let bestT = Infinity;
        for (const j of near(end)) {
          if (used[j]) continue;
          const s = cand[j];
          const nxt = Math.hypot(s.a.x - end.x, s.a.y - end.y) < 4 ? s.b : s.a;
          const t = turn(prev, end, nxt);
          if (Math.abs(t) > (25 * Math.PI) / 180) continue;
          if (Math.abs(t0) > (6 * Math.PI) / 180 && Math.sign(t0) !== Math.sign(t + t0)) continue;
          const dev = Math.abs(t - t0 / 3);
          if (dev < bestT) {
            bestT = dev;
            best = j;
            bestNxt = nxt;
          }
        }
        if (best < 0 || !bestNxt) break;
        used[best] = 1;
        pts.push(bestNxt);
      }
    }
    if (pts.length < 5) continue;
    // 円に乗る区間を探す（端に直線などが混ざっていれば少しずつ削る）
    let circ: { c: Vec2; r: number } | null = null;
    trim: for (let cut = 0; cut <= Math.floor(pts.length * 0.3); cut++)
      for (let lo = 0; lo <= cut; lo++) {
        const sub = pts.slice(lo, pts.length - (cut - lo));
        if (sub.length < 5) break trim;
        const c = circleOf(sub[0], sub[Math.floor(sub.length / 2)], sub[sub.length - 1]);
        if (!c || c.r < minR || c.r > maxR) continue;
        if (sub.some((p) => Math.abs(Math.hypot(p.x - c.c.x, p.y - c.c.y) - c.r) > Math.max(6, c.r * 0.03))) continue;
        circ = c;
        pts.splice(0, pts.length, ...sub);
        break trim;
      }
    if (!circ) continue;
    let sweep = 0;
    for (let k = 1; k + 1 < pts.length; k++) sweep += turn(pts[k - 1], pts[k], pts[k + 1]);
    // 折れ線の頂点での曲がりの合計は (n-1)/n 分しか数えないので、両端の半分ずつを足す
    sweep *= (pts.length - 1) / Math.max(1, pts.length - 2);
    if (Math.abs(sweep) < (20 * Math.PI) / 180) continue;
    const a0 = Math.atan2(pts[0].y - circ.c.y, pts[0].x - circ.c.x);
    const n = Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6);
    const step = sweep / n;
    const P = (a: number) => ({ x: circ.c.x + Math.cos(a) * circ.r, y: circ.c.y + Math.sin(a) * circ.r });
    const kk = (4 / 3) * Math.tan(Math.abs(step) / 4) * circ.r;
    for (let k = 0; k < n; k++) {
      const s0 = a0 + step * k;
      const s1 = s0 + step;
      const sg = Math.sign(step);
      const p0 = P(s0);
      const p3 = P(s1);
      out.push({
        p0,
        p1: { x: p0.x - Math.sin(s0) * kk * sg, y: p0.y + Math.cos(s0) * kk * sg },
        p2: { x: p3.x + Math.sin(s1) * kk * sg, y: p3.y - Math.cos(s1) * kk * sg },
        p3,
        width: w,
        poly: true,
      });
    }
  }
  return out;
}

/**
 * 手描き風の図面の、開き戸の軌跡（3〜6 本の折れ線で描いた 1/4 円）を円弧にする。
 *
 * polylineArcs は細かい折れ線（1 本 26cm まで・曲がり 25° まで・5 点以上が円に乗る）を見るので、粗く揺れた弧は拾えず、
 * 戸が引戸・通り抜けになっていた。粗い弧は家具・植栽の曲線とまぎれやすいので、形をすべて満たすものだけを戸にする:
 * 同じ向きに曲がり続ける 3〜6 本、両端と直角の角（吊元）が 1/4 円をなす（途中の点も半径 ±9%）、半径 500〜1,000mm、
 * 吊元から一方の端まで戸の板の線（7 割以上）があり、板が図面の縦横に沿う。元に戻す切り替え: globalThis.__NO_SKETCH_ARC
 */
export function sketchDoorArcs(segs: Seg[]): Arc[] {
  if ((globalThis as { __NO_SKETCH_ARC?: boolean }).__NO_SKETCH_ARC) return [];
  const cand = segs.filter((s) => !s.dashed && segLen(s) >= 90 && segLen(s) <= 700);
  const cell = 20;
  const at = new Map<string, number[]>();
  cand.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = `${Math.round(p.x / cell)},${Math.round(p.y / cell)}`;
      at.set(k, [...(at.get(k) ?? []), i]);
    }
  });
  const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
  const next = (p: Vec2): [number, Vec2][] => {
    const out = new Map<number, Vec2>();
    const kx = Math.round(p.x / cell);
    const ky = Math.round(p.y / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of at.get(`${kx + dx},${ky + dy}`) ?? []) {
          if (dist(cand[i].a, p) < 5) out.set(i, cand[i].b);
          else if (dist(cand[i].b, p) < 5) out.set(i, cand[i].a);
        }
    return [...out];
  };
  const turn = (a: Vec2, b: Vec2, c: Vec2) => {
    let d = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
  };
  /** 吊元 c から端 e まで、戸の板の線がどれだけ通っているか */
  const leaf = (c: Vec2, e: Vec2, r: number) => {
    const u = { x: (e.x - c.x) / r, y: (e.y - c.y) / r };
    const iv: [number, number][] = [];
    for (const s of segs) {
      if (s.dashed) continue;
      const ta = (s.a.x - c.x) * u.x + (s.a.y - c.y) * u.y;
      const tb = (s.b.x - c.x) * u.x + (s.b.y - c.y) * u.y;
      const oa = -(s.a.x - c.x) * u.y + (s.a.y - c.y) * u.x;
      const ob = -(s.b.x - c.x) * u.y + (s.b.y - c.y) * u.x;
      if (Math.max(Math.abs(oa), Math.abs(ob)) > 70 || Math.abs(oa - ob) > Math.abs(ta - tb) * 0.25) continue;
      // 戸先を越えて続く線は、壁・床の線
      if (Math.max(ta, tb) > r + 70) continue;
      if (Math.max(ta, tb) > 0) iv.push([Math.max(0, Math.min(ta, tb)), Math.min(r, Math.max(ta, tb))]);
    }
    return intervalsLength(mergeIntervals(iv, 20)) / r;
  };
  const found: { arc: Arc; dev: number; ids: number[]; c: Vec2 }[] = [];
  const LO = (8 * Math.PI) / 180;
  const HI = (55 * Math.PI) / 180;
  for (let i = 0; i < cand.length; i++)
    for (const [s0, s1] of [
      [cand[i].a, cand[i].b],
      [cand[i].b, cand[i].a],
    ]) {
      const pts = [s0, s1];
      const ids = [i];
      let sign = 0;
      while (ids.length < 6) {
        let best: [number, Vec2, number] | null = null;
        for (const [j, q] of next(pts[pts.length - 1])) {
          if (ids.includes(j) || cand[j].width !== cand[i].width) continue;
          const t = turn(pts[pts.length - 2], pts[pts.length - 1], q);
          if (Math.abs(t) < LO || Math.abs(t) > HI || (sign && Math.sign(t) !== sign)) continue;
          if (!best || Math.abs(t) < Math.abs(best[2])) best = [j, q, t];
        }
        if (!best) break;
        sign = Math.sign(best[2]);
        ids.push(best[0]);
        pts.push(best[1]);
        if (ids.length < 3) continue;
        const e0 = pts[0];
        const e1 = pts[pts.length - 1];
        const r = dist(e0, e1) / Math.SQRT2;
        if (r < 500 || r > 1000) continue;
        // 曲がる向きの側にある、直角の角
        const mx = (e0.x + e1.x) / 2;
        const my = (e0.y + e1.y) / 2;
        const c = { x: mx - (sign * (e1.y - e0.y)) / 2, y: my + (sign * (e1.x - e0.x)) / 2 };
        const dev = Math.max(...pts.map((q) => Math.abs(dist(q, c) - r))) / r;
        if (dev > 0.09) continue;
        const ang = Math.abs(Math.atan2(e0.y - c.y, e0.x - c.x)) % (Math.PI / 2);
        if (Math.min(ang, Math.PI / 2 - ang) > (8 * Math.PI) / 180) continue;
        const l0 = leaf(c, e0, r);
        const l1 = leaf(c, e1, r);
        if (Math.max(l0, l1) < 0.7) continue;
        // 板は e1 の側に置く（閉じた位置が先）。向きは縦横にそろえる
        const [sh, lf] = l1 >= l0 ? [e0, e1] : [e1, e0];
        const snap = (e: Vec2) => (Math.abs(e.x - c.x) > Math.abs(e.y - c.y) ? { x: c.x + Math.sign(e.x - c.x) * r, y: c.y } : { x: c.x, y: c.y + Math.sign(e.y - c.y) * r });
        const p0 = snap(sh);
        const p3 = snap(lf);
        const k = 0.5523;
        found.push({ arc: { p0, p1: { x: p0.x + (p3.x - c.x) * k, y: p0.y + (p3.y - c.y) * k }, p2: { x: p3.x + (p0.x - c.x) * k, y: p3.y + (p0.y - c.y) * k }, p3, width: cand[i].width }, dev, ids: [...ids], c });
      }
    }
  found.sort((a, b) => a.dev - b.dev);
  const used = new Set<number>();
  const out: Arc[] = [];
  for (const f of found) {
    if (f.ids.some((j) => used.has(j))) continue;
    f.ids.forEach((j) => used.add(j));
    out.push(f.arc);
  }
  return out;
}

interface DoorSym {
  g: number;
  o: number;
  d: number;
  t0: number;
  t1: number;
  kind: 'door';
  hingeAtStart: boolean;
  swingSign: 1 | -1;
  confidence: number;
}

/**
 * 開き戸記号の検出: 円弧（中心=吊元、半径=扉幅、約90度）
 * 開口 = 吊元 → 戸先側の円弧端点 (壁上の点)
 */
/**
 * 同心に近い 2 本の円弧（壁の内側線と外側線）を、弦に沿った直線壁 2 本（平行線ペア）に置き換える。
 * 円弧の壁は角度グループ・平行線ペアの検出に乗らないため、ここで直線化して壁検出に渡す。
 */
export function curvedWallChords(arcs: Arc[], segs: Seg[], heavyT: number | null, O: WallDetectOptions): { segs: Seg[]; used: Set<Arc> } {
  // 壁線（太線）の端点。曲線壁は直線壁の続きとして描かれるので、円弧の両端に壁線の端が無ければ家具・設備の円弧とみなす
  const wallEnds: Vec2[] = [];
  for (const s of segs) {
    if (segLen(s) < 60) continue;
    if (heavyT != null && s.source === 'stroke' && s.width < heavyT) continue;
    wallEnds.push(s.a, s.b);
  }
  const touchesWall = (p: Vec2) => wallEnds.some((e) => Math.hypot(e.x - p.x, e.y - p.y) < 120);
  interface A {
    c: Vec2;
    r: number;
    e0: Vec2;
    e1: Vec2;
    width: number | undefined;
    used: boolean;
    arcs: Arc[];
  }
  const parts: A[] = [];
  for (const a of arcs) {
    if (a.poly) continue;
    const circ = circleOf(a.p0, bez(a, 0.5), a.p3);
    if (!circ || circ.r < 300 || circ.r > 8000) continue;
    const q = bez(a, 0.25);
    if (Math.abs(Math.hypot(q.x - circ.c.x, q.y - circ.c.y) - circ.r) > circ.r * 0.03) continue;
    // 同一円の連続ベジェをつなぐ（端点が一致するもの）
    const m = parts.find(
      (p) =>
        Math.hypot(p.c.x - circ.c.x, p.c.y - circ.c.y) < 10 &&
        Math.abs(p.r - circ.r) < 10 &&
        [p.e0, p.e1].some((e) => [a.p0, a.p3].some((f) => Math.hypot(e.x - f.x, e.y - f.y) < 5)),
    );
    if (m) {
      const pts = [m.e0, m.e1, a.p0, a.p3];
      let best = [m.e0, m.e1];
      let bd = -1;
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++) {
          const dd = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
          if (dd > bd) {
            bd = dd;
            best = [pts[i], pts[j]];
          }
        }
      m.e0 = best[0];
      m.e1 = best[1];
      m.arcs.push(a);
    } else parts.push({ c: circ.c, r: circ.r, e0: a.p0, e1: a.p3, width: a.width, used: false, arcs: [a] });
  }
  const used = new Set<Arc>();
  const spanOf = (p: A) => {
    const a0 = Math.atan2(p.e0.y - p.c.y, p.e0.x - p.c.x);
    const a1 = Math.atan2(p.e1.y - p.c.y, p.e1.x - p.c.x);
    let d = Math.abs(a1 - a0);
    if (d > Math.PI) d = 2 * Math.PI - d;
    return d;
  };
  const out: Seg[] = [];
  for (let i = 0; i < parts.length; i++) {
    const P = parts[i];
    if (P.used) continue;
    const sp = spanOf(P);
    // 30°〜150°の円弧のみ（半円・全円は家具・設備）
    if (sp < Math.PI / 6 || sp > Math.PI * (150 / 180)) continue;
    if (!touchesWall(P.e0) || !touchesWall(P.e1)) continue;
    for (let j = i + 1; j < parts.length; j++) {
      const Q = parts[j];
      if (Q.used) continue;
      const sq = spanOf(Q);
      if (sq < Math.PI / 6 || sq > Math.PI * (150 / 180)) continue;
      if (!touchesWall(Q.e0) || !touchesWall(Q.e1)) continue;
      if (Math.hypot(P.c.x - Q.c.x, P.c.y - Q.c.y) > O.maxThickness) continue;
      if (Math.abs(P.r - Q.r) > O.maxThickness) continue;
      // 端点同士を対応づけ、その距離が壁厚になる
      const d00 = Math.hypot(P.e0.x - Q.e0.x, P.e0.y - Q.e0.y);
      const d11 = Math.hypot(P.e1.x - Q.e1.x, P.e1.y - Q.e1.y);
      const d01 = Math.hypot(P.e0.x - Q.e1.x, P.e0.y - Q.e1.y);
      const d10 = Math.hypot(P.e1.x - Q.e0.x, P.e1.y - Q.e0.y);
      const straight = d00 + d11 <= d01 + d10;
      const tA = straight ? d00 : d01;
      const tB = straight ? d11 : d10;
      const t = (tA + tB) / 2;
      if (Math.min(tA, tB) < O.minThickness * 0.8 || Math.max(tA, tB) > O.maxThickness) continue;
      if (Math.abs(tA - tB) > t * 0.5) continue;
      // 線幅が分かる図面では、太線（壁線）であること
      if (heavyT != null && P.width != null && Q.width != null && Math.max(P.width, Q.width) < heavyT) continue;
      const Qe0 = straight ? Q.e0 : Q.e1;
      const Qe1 = straight ? Q.e1 : Q.e0;
      // 中心線の弦
      const m0 = { x: (P.e0.x + Qe0.x) / 2, y: (P.e0.y + Qe0.y) / 2 };
      const m1 = { x: (P.e1.x + Qe1.x) / 2, y: (P.e1.y + Qe1.y) / 2 };
      const L = Math.hypot(m1.x - m0.x, m1.y - m0.y);
      if (L < 300) continue;
      const nx = -(m1.y - m0.y) / L;
      const ny = (m1.x - m0.x) / L;
      const w = Math.max(1, heavyT ?? 1, P.width ?? 0, Q.width ?? 0);
      for (const sgn of [-1, 1]) {
        out.push({
          a: { x: m0.x + nx * sgn * (t / 2), y: m0.y + ny * sgn * (t / 2) },
          b: { x: m1.x + nx * sgn * (t / 2), y: m1.y + ny * sgn * (t / 2) },
          width: w,
          dashed: false,
          source: 'stroke',
        });
      }
      P.used = Q.used = true;
      for (const a of [...P.arcs, ...Q.arcs]) used.add(a);
      // 同じ円の弧が、壁の線と塗りの縁などで二重に描かれている図: 残った 1 本が戸の円弧に見えて、R の壁の端に戸ができていた。
      // 切り替え: globalThis.__NO_ROUND_WALL_TWIN
      if (!(globalThis as { __NO_ROUND_WALL_TWIN?: boolean }).__NO_ROUND_WALL_TWIN)
        for (const R of parts) {
          const twin = [P, Q].some((S) => Math.hypot(S.c.x - R.c.x, S.c.y - R.c.y) < 25 && Math.abs(S.r - R.r) < 25);
          const near = (p: Vec2) => [P.e0, P.e1, Q.e0, Q.e1].some((e) => Math.hypot(e.x - p.x, e.y - p.y) < t * 1.5);
          if (R === P || R === Q || R.used || !twin || !near(R.e0) || !near(R.e1)) continue;
          R.used = true;
          for (const a of R.arcs) used.add(a);
        }
      if ((globalThis as any).__WALLDBG) console.log('CHORD', Math.round(m0.x), Math.round(m0.y), '->', Math.round(m1.x), Math.round(m1.y), 't', Math.round(t), 'r', Math.round(P.r), Math.round(Q.r), 'span', Math.round((sp * 180) / Math.PI), Math.round((sq * 180) / Math.PI), 'w', P.width, Q.width, 'heavyT', heavyT);
      break;
    }
  }
  return { segs: out, used };
}

export function detectDoorSymbols(arcs: Arc[], segs: Seg[], groups: AngleGroup[], heavyT: number | null = null, inWall?: (c: Vec2, e: Vec2) => number, marked?: (c: Vec2, e: Vec2) => boolean, inGap?: (c: Vec2, e: Vec2) => boolean, ticked?: (c: Vec2, e: Vec2) => boolean): DoorSym[] {
  // 連続するベジェを同一円弧にまとめる
  interface A {
    c: Vec2;
    r: number;
    e0: Vec2;
    e1: Vec2;
    poly: boolean;
    /** 開いた板の戸先（破線の板から分かったもの: dashedSwings.ts） */
    tip?: Vec2;
  }
  // 収納の両開き戸は 1 枚 25〜40cm のことがある。1 枚だけの小さい弧は設備・家具の丸みと区別できないので、
  // 同じ大きさの弧が向かい合って並ぶときだけ戸とみなす。切り替え: globalThis.__NO_SMALL_PAIR
  const smallPair = !(globalThis as { __NO_SMALL_PAIR?: boolean }).__NO_SMALL_PAIR;
  const parts: A[] = [];
  for (const a of arcs) {
    const circ = circleOf(a.p0, bez(a, 0.5), a.p3);
    if (!circ || circ.r < (smallPair ? 250 : 400) || circ.r > 1400) continue;
    // 円弧であることの確認
    const q = bez(a, 0.25);
    if (Math.abs(Math.hypot(q.x - circ.c.x, q.y - circ.c.y) - circ.r) > circ.r * 0.03) continue;
    // 背中合わせに並んだ 2 枚の戸（吊元が 1 本の方立の両側にあり、2〜3cm しか離れていない）は、それぞれが 1/4 円。
    // 1 つの弧の続きとしてつなぐと半円になり、2 枚とも戸でなくなっていた。元に戻す切り替え: globalThis.__NO_BACK_TO_BACK_DOORS
    const chord = (e0: Vec2, e1: Vec2, r: number) => Math.hypot(e0.x - e1.x, e0.y - e1.y) / r;
    const apart = (p: A) =>
      !(globalThis as { __NO_BACK_TO_BACK_DOORS?: boolean }).__NO_BACK_TO_BACK_DOORS &&
      [chord(p.e0, p.e1, p.r), chord(a.p0, a.p3, circ.r)].every((q) => q > 1.25 && q < 1.55) &&
      Math.hypot(p.c.x - circ.c.x, p.c.y - circ.c.y) > 8 &&
      Math.max(...[a.p0, a.p3].map((q) => Math.min(Math.hypot(q.x - p.e0.x, q.y - p.e0.y), Math.hypot(q.x - p.e1.x, q.y - p.e1.y)))) > circ.r * 0.5;
    const m = parts.find((p) => Math.hypot(p.c.x - circ.c.x, p.c.y - circ.c.y) < 25 && Math.abs(p.r - circ.r) < 25 && !apart(p));
    if (m) {
      // 端点をつなげる
      const pts = [m.e0, m.e1, a.p0, a.p3];
      let best = [m.e0, m.e1];
      let bd = -1;
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++) {
          const dd = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
          if (dd > bd) {
            bd = dd;
            best = [pts[i], pts[j]];
          }
        }
      m.e0 = best[0];
      m.e1 = best[1];
    } else parts.push({ c: circ.c, r: circ.r, e0: a.p0, e1: a.p3, poly: !!a.poly, ...(a.tip ? { tip: a.tip } : {}) });
  }
  // 折れ線から復元した円弧のうち、同心でわずかに半径の違う相手があるもの（R の壁の内外の線）は扉ではない
  const wallArc = (p: (typeof parts)[number]) =>
    p.poly && parts.some((q) => q !== p && Math.hypot(q.c.x - p.c.x, q.c.y - p.c.y) < 150 && Math.abs(q.r - p.r) > 40 && Math.abs(q.r - p.r) < 300);
  /** 吊元 c から向き v・長さ r の区間が、太線の壁の中か（両側 20cm までに、区間の 7 割以上を通る太線が 6cm 以上離れて 2 本以上） */
  const throughWall = (c: Vec2, e: Vec2, r: number): boolean => {
    const u = { x: (e.x - c.x) / r, y: (e.y - c.y) / r };
    const os: number[] = [];
    const cov = new Map<number, [number, number][]>();
    for (const s of segs) {
      if (s.dashed || !(s.source === 'fill' || (heavyT != null && s.width >= heavyT))) continue;
      const oa = -(s.a.x - c.x) * u.y + (s.a.y - c.y) * u.x;
      const ob = -(s.b.x - c.x) * u.y + (s.b.y - c.y) * u.x;
      if (Math.abs(oa - ob) > 6 || Math.abs(oa) > 200) continue;
      const ta = (s.a.x - c.x) * u.x + (s.a.y - c.y) * u.y;
      const tb = (s.b.x - c.x) * u.x + (s.b.y - c.y) * u.y;
      const iv: [number, number] = [Math.max(0, Math.min(ta, tb)), Math.min(r, Math.max(ta, tb))];
      if (iv[1] <= iv[0]) continue;
      const key = Math.round(oa / 8);
      cov.set(key, [...(cov.get(key) ?? []), iv]);
    }
    for (const [k, iv] of cov) if (intervalsLength(mergeIntervals(iv, 20)) >= r * 0.7) os.push(k * 8);
    return os.length >= 2 && Math.max(...os) - Math.min(...os) >= 60;
  };
  const out: (DoorSym & { r: number })[] = [];
  // 戸の閉じた位置に目盛りを付ける図面か: 戸の大きさの弧の 3 分の 1 以上（4 枚以上）で、片方の端だけに目盛りがある
  const doorSized = ticked ? parts.filter((p) => p.r >= 500 && p.r <= 1200 && Math.hypot(p.e0.x - p.e1.x, p.e0.y - p.e1.y) > p.r * 1.2) : [];
  const oneTick = doorSized.filter((p) => ticked!(p.c, p.e0) !== ticked!(p.c, p.e1)).length;
  if (oneTick < 4 || oneTick < doorSized.length * 0.35) ticked = undefined;
  if ((globalThis as any).__WALLDBG) console.log('DOORTICK', oneTick, doorSized.length);
  for (const p of parts) {
    const v0 = { x: p.e0.x - p.c.x, y: p.e0.y - p.c.y };
    const v1 = { x: p.e1.x - p.c.x, y: p.e1.y - p.c.y };
    const cosang = (v0.x * v1.x + v0.y * v1.y) / (Math.hypot(v0.x, v0.y) * Math.hypot(v1.x, v1.y));
    // 開きかけで描いた戸（浴室・収納の両開き）: 弧が 45〜76° で止まり、板は斜め。片方の端だけが壁の向きにぴったり乗っていて（閉じた位置）、
    // もう片方の端に、吊元からの板がある。元に戻す切り替え: globalThis.__NO_AJAR_DOOR
    const ajar = cosang > 0.24 && cosang < 0.71 && !p.poly && !(globalThis as { __NO_AJAR_DOOR?: boolean }).__NO_AJAR_DOOR;
    if (Math.abs(cosang) > 0.26 && !ajar) continue; // 約90度
    // 扉の線（吊元→戸先）がある端点を T とする
    // 折れ線から復元した円弧は端が数度手前で終わることがあり（83° など）、戸の板は厚み 30〜40 の長方形で描かれる。
    // 端点どうしの距離だけで見ると 60mm を超えて「板なし」になる（事例03の玄関ドア・勝手口）ので、
    // 「吊元から出て、長さが半径とほぼ同じで、弧の端の方向（±12°）を向く線」も板とみなす
    const eAng = (e: Vec2) => Math.atan2(e.y - p.c.y, e.x - p.c.x);
    const leafLike = (near: Vec2, far: Vec2, e: Vec2) => {
      if (Math.hypot(near.x - p.c.x, near.y - p.c.y) >= 45) return false;
      const d = Math.hypot(far.x - p.c.x, far.y - p.c.y);
      if (Math.abs(d - p.r) > Math.max(60, p.r * 0.08)) return false;
      let da = Math.abs(Math.atan2(far.y - p.c.y, far.x - p.c.x) - eAng(e));
      if (da > Math.PI) da = 2 * Math.PI - da;
      return da < ((p.poly ? 12 : 5) * Math.PI) / 180;
    };
    /** 弧の端 e の側にある戸の板の、戸先側の端点（無ければ null） */
    const leafEnd = (e: Vec2): Vec2 | null => {
      for (const s of segs) {
        if ((Math.hypot(s.a.x - p.c.x, s.a.y - p.c.y) < 40 && Math.hypot(s.b.x - e.x, s.b.y - e.y) < 60) || leafLike(s.a, s.b, e)) return s.b;
        if ((Math.hypot(s.b.x - p.c.x, s.b.y - p.c.y) < 40 && Math.hypot(s.a.x - e.x, s.a.y - e.y) < 60) || leafLike(s.b, s.a, e)) return s.a;
      }
      return null;
    };
    if (wallArc(p)) continue;
    const le0 = leafEnd(p.e0);
    const le1 = leafEnd(p.e1);
    const l0 = !!le0;
    const l1 = !!le1;
    // 折れ線の円弧は家具・設備の曲線も多いので、扉の線（吊元→戸先）があるものだけ
    if (p.poly && !l0 && !l1) continue;
    let closedEnd: Vec2 | null = null;
    if (ajar) {
      /** 弧の端の向きと、いちばん近い壁の向きとの差 */
      const off = (e: Vec2) => Math.min(...groups.map((g) => Math.asin(Math.min(1, Math.abs((e.x - p.c.x) * g.n.x + (e.y - p.c.y) * g.n.y) / p.r))));
      const near = 4.5 * (Math.PI / 180);
      const a0 = off(p.e0) < near;
      const a1 = off(p.e1) < near;
      /** 斜めの板（骨組みから壁の帯を作った図では、帯の中にかかる根元が切り取られているので、戸先から吊元へ向かう線で見る） */
      const slantLeaf = (e: Vec2) =>
        segs.some((s) => {
          const [tip, root] = Math.hypot(s.a.x - e.x, s.a.y - e.y) < Math.hypot(s.b.x - e.x, s.b.y - e.y) ? [s.a, s.b] : [s.b, s.a];
          const len = Math.hypot(tip.x - root.x, tip.y - root.y);
          if (s.dashed || Math.hypot(tip.x - e.x, tip.y - e.y) > 30 || len < p.r * 0.6 || len > p.r + 40) return false;
          return Math.abs((p.c.x - tip.x) * (root.y - tip.y) - (p.c.y - tip.y) * (root.x - tip.x)) / len < 25 && Math.hypot(root.x - p.c.x, root.y - p.c.y) < p.r * 0.4;
        });
      const s0 = l0 || slantLeaf(p.e0);
      const s1 = l1 || slantLeaf(p.e1);
      if (a0 && s1 && (!a1 || !s0)) closedEnd = p.e0;
      else if (a1 && s0 && (!a0 || !s1)) closedEnd = p.e1;
      if (!closedEnd && Math.abs(cosang) > 0.26) continue;
    }
    const candidates: [Vec2, Vec2][] = closedEnd ? [[closedEnd, closedEnd === p.e0 ? p.e1 : p.e0]] : l0 && !l1 ? [[p.e1, p.e0]] : l1 && !l0 ? [[p.e0, p.e1]] : [[p.e0, p.e1], [p.e1, p.e0]];
    // 戸の板が弧のどちらの端にあるか決まらないとき（壁の面の線が吊元から出ていると、両方に板があるように見える）は、
    // 太線の壁の中を通る側を「閉じた位置」にしない。切り替え: globalThis.__NO_DOOR_SIDE_WALL
    if (candidates.length === 2 && !(globalThis as { __NO_DOOR_SIDE_WALL?: boolean }).__NO_DOOR_SIDE_WALL && throughWall(p.c, candidates[0][0], p.r) && !throughWall(p.c, candidates[1][0], p.r)) candidates.reverse();
    // 骨組みから読んだ壁: 両脇に壁がある切れ目にちょうど収まる側が、閉じた位置。破線の板が描いてあれば、その反対の端
    // 通り口の印がどちらかの端だけにあるときは、印のほうが確か
    // 閉じた位置の板の真ん中に短い目盛りがあれば、それがいちばん確か（tickLeaves.ts）。寸法線の両端の黒丸は、通り口の印に見えることがある
    const [k0, k1] = [!closedEnd && !!ticked?.(p.c, p.e0), !closedEnd && !!ticked?.(p.c, p.e1)];
    if (k0 !== k1) {
      closedEnd = k0 ? p.e0 : p.e1;
      candidates.splice(0, candidates.length, [closedEnd, k0 ? p.e1 : p.e0]);
    }
    const byMark = !!marked && marked(p.c, p.e0) !== marked(p.c, p.e1);
    const g0 = !closedEnd && !p.tip && !byMark && !!inGap?.(p.c, p.e0);
    const g1 = !closedEnd && !p.tip && !byMark && !!inGap?.(p.c, p.e1);
    if (k0 === k1 && (p.tip || g0 !== g1)) {
      const shut = p.tip ? (p.tip === p.e0 ? p.e1 : p.e0) : g0 ? p.e0 : p.e1;
      closedEnd = shut;
      candidates.splice(0, candidates.length, [shut, shut === p.e0 ? p.e1 : p.e0]);
    }
    const m0 = !closedEnd && !!marked?.(p.c, p.e0);
    const m1 = !closedEnd && !!marked?.(p.c, p.e1);
    if (m0 !== m1) candidates.splice(0, candidates.length, m0 ? [p.e0, p.e1] : [p.e1, p.e0]);
    else if (inWall && !closedEnd) {
      const w0 = inWall(p.c, p.e0);
      const w1 = inWall(p.c, p.e1);
      if (w0 > 0.5 && w1 > 0.5) continue;
      if (w0 > 0.5 || w1 > 0.5) candidates.splice(0, candidates.length, w0 > 0.5 ? [p.e1, p.e0] : [p.e0, p.e1]);
    }
    for (const [S0, T] of candidates) {
      // 板（吊元→戸先 T）が分かっているときは、閉じた位置 S は板に直角の向き。
      // 折れ線の弧は端が手前で終わる（83° など）ので、弧の端そのものを使うと壁の向きから 7° ずれて落ちていた
      let S = S0;
      const tip = !closedEnd && l0 !== l1 ? (T === p.e0 ? le0 : le1) : null;
      if (tip) {
        const tl = Math.hypot(tip.x - p.c.x, tip.y - p.c.y) || 1;
        const vx = (tip.x - p.c.x) / tl;
        const vy = (tip.y - p.c.y) / tl;
        const sg = -vy * (S0.x - p.c.x) + vx * (S0.y - p.c.y) >= 0 ? 1 : -1;
        S = { x: p.c.x - vy * sg * p.r, y: p.c.y + vx * sg * p.r };
      }
      const groupAt = (q: Vec2) => {
        const dir = Math.atan2(q.y - p.c.y, q.x - p.c.x);
        let th = dir < 0 ? dir + Math.PI : dir;
        if (th >= Math.PI) th -= Math.PI;
        return groups.findIndex((g) => {
          let d = Math.abs(g.theta - th) % Math.PI;
          if (d > Math.PI / 2) d = Math.PI - d;
          // 折れ線から復元した円弧は端点が数 mm ずれるので少し甘く
          return d < ((p.poly || inWall || closedEnd ? 6 : 3) * Math.PI) / 180;
        });
      };
      let gi = groupAt(S);
      // 小さい戸では、板とみなした線の傾き（端が 6cm まで離れてよい）が 9° にもなる。そのときは弧の端そのものの向きで見る
      if (gi < 0 && smallPair && (p.r < 400 || inWall) && (gi = groupAt(S0)) >= 0) S = S0;
      if (gi < 0) continue;
      const g = groups[gi];
      const tc = p.c.x * g.u.x + p.c.y * g.u.y;
      const ts = S.x * g.u.x + S.y * g.u.y;
      const o = p.c.x * g.n.x + p.c.y * g.n.y;
      const sw = (T.x - p.c.x) * g.n.x + (T.y - p.c.y) * g.n.y;
      out.push({
        g: gi,
        o,
        d: 0,
        t0: Math.min(tc, ts),
        t1: Math.max(tc, ts),
        kind: 'door',
        hingeAtStart: tc < ts,
        swingSign: sw > 0 ? 1 : -1,
        confidence: closedEnd ? 0.9 : l0 !== l1 ? 0.95 : 0.75,
        r: p.r,
      });
      // 小さい両開きは、向かい合う相手があった向きだけが残るので、どちらの向きも候補にする
      if (p.r < 400 && l0 === l1) continue;
      break;
    }
  }
  // 両開き（隣接する同軸の扉）を1つに
  out.sort((a, b) => a.g - b.g || a.o - b.o || a.t0 - b.t0);
  // 吊元の高さが 1〜2mm 違う 2 枚は同じ軸として、位置の順に並べる（芯の差だけで並ぶと、左右が逆に並んで両開きにまとまらない）
  if (smallPair) {
    const axis = new Map<DoorSym, number>();
    out.forEach((d, i) => axis.set(d, i && out[i - 1].g === d.g && d.o - out[i - 1].o < 12 ? axis.get(out[i - 1])! : i));
    out.sort((a, b) => axis.get(a)! - axis.get(b)! || a.t0 - b.t0);
  }
  const merged: (DoorSym & { r: number; pair?: boolean })[] = [];
  for (const d of out) {
    const last = merged[merged.length - 1];
    if (last && last.g === d.g && Math.abs(last.o - d.o) < 30 && d.t0 - last.t1 < 60 && d.t0 >= last.t0) {
      // すでに 2 枚の合わさった両開きの隣は、別の両開き
      if (last.r < 400 !== d.r < 400 || (last.pair && d.hingeAtStart && !(globalThis as { __NO_BACK_TO_BACK_DOORS?: boolean }).__NO_BACK_TO_BACK_DOORS)) {
        merged.push({ ...d });
        continue;
      }
      last.t1 = Math.max(last.t1, d.t1);
      if (Math.abs(last.r - d.r) <= 25 && last.hingeAtStart && !d.hingeAtStart && last.swingSign === d.swingSign) last.pair = true;
      continue;
    }
    merged.push({ ...d });
  }
  return merged.filter((d) => d.r >= 400 || d.pair).map(({ r: _r, pair: _p, ...d }) => d);
}

interface Axis {
  g: number;
  o: number;
  d: number;
  pieces: WallPiece[];
  openings: DetectedOpening[];
}

function mergeAxes(pieces: WallPiece[], joinGap: number): Axis[] {
  const byG = new Map<number, WallPiece[]>();
  for (const p of pieces) {
    if (!byG.has(p.g)) byG.set(p.g, []);
    byG.get(p.g)!.push(p);
  }
  const axes: Axis[] = [];
  for (const [g, ps] of byG) {
    ps.sort((a, b) => a.o - b.o);
    // オフセットでクラスタリング
    const clusters: WallPiece[][] = [];
    for (const p of ps) {
      const c = clusters.find((cl) => Math.abs(cl[0].o - p.o) < 15 && Math.abs(cl[0].d - p.d) < 25);
      if (c) c.push(p);
      else clusters.push([p]);
    }
    for (const cl of clusters) {
      const wsum = cl.reduce((s, p) => s + (p.t1 - p.t0), 0);
      const o = cl.reduce((s, p) => s + p.o * (p.t1 - p.t0), 0) / wsum;
      const d = cl.reduce((s, p) => s + p.d * (p.t1 - p.t0), 0) / wsum;
      const iv = mergeIntervals(
        cl.map((p) => [p.t0, p.t1] as [number, number]),
        joinGap,
      );
      // 同じ軸でも大きく離れたもの（別の図）は別軸として扱う必要はない（区間で表現）
      axes.push({ g, o, d, pieces: iv.map(([t0, t1]) => ({ g, o, d, t0, t1 })), openings: [] });
    }
  }
  return axes;
}

function classifyGap(
  g: number,
  o: number,
  d: number,
  gs: number,
  ge: number,
  _grp: AngleGroup,
  lines: Line[],
  infills: Infill[],
  /** 隙間の両端の壁片が、どちらも柱の塗り（壁厚ほどの正方形）だけか */
  betweenPosts = false,
  /** 帯の中の線とみなす、壁の面からの出 */
  pad = 4,
): DetectedOpening {
  const gap = ge - gs;
  // infill（壁の間の平行線）による判定
  const inf = infills.filter((f) => f.g === g && Math.abs(f.o - o) < 20 && f.t0 < ge && f.t1 > gs);
  const infCover = intervalsLength(mergeIntervals(inf.map((f) => [Math.max(gs, f.t0), Math.min(ge, f.t1)] as [number, number])));
  const passes = (at: number): boolean => {
    let lo = false;
    let hi = false;
    for (const l of lines) {
      if (Math.abs(l.o - at) > 3) continue;
      if (l.t0 < gs - 150 && l.t1 > gs - 1500) lo = true;
      if (l.t1 > ge + 150 && l.t0 < ge + 1500) hi = true;
    }
    return lo && hi;
  };
  // 帯の中の平行線（サッシ・引戸）: 2本以上の異なる位置の線が開口の大部分を覆う
  const inBand = lines.filter(
    (l) =>
      Math.abs(l.o - o) <= d / 2 + pad &&
      Math.min(l.t1, ge) - Math.max(l.t0, gs) >= Math.min(150, gap * 0.3) &&
      // サッシ・引戸の線は開口内に収まる（壁面の線のように開口外へ長く伸びない）
      l.t0 > gs - 150 &&
      l.t1 < ge + 150 &&
      // 骨組みから読んだ壁の間: 通り芯（一点鎖線）は同じ位置の線が両隣へ続く。サッシ・引戸の線ではない
      !(pad > 4 && passes(l.o)),
  );
  const bandIv = mergeIntervals(inBand.map((l) => [Math.max(gs, l.t0), Math.min(ge, l.t1)] as [number, number]), 40);
  const bandCover = intervalsLength(bandIv);
  const offs = [...new Set(inBand.map((l) => Math.round(l.o - o)))];
  const spread = offs.length ? Math.max(...offs) - Math.min(...offs) : 0;
  // 帯の中の線が「サッシ・引戸」に見えるか: どれか 1 つの位置の線が開口の大半を覆う（枠・敷居の線は端から端まで通る）か、
  // 位置の違う線どうしが重なっている（引違いの障子は召し合わせで重なる）こと。
  // 位置の違う線が、重ならずに入れ替わりで並ぶだけなら窓ではない: 階段の側桁の線 → 踊り場の縁の線、のように、
  // 別々の物の縁がたまたま帯の中に並んだもの（事例36 2 階: 階段室の東西の壁の柱と柱の間 3.5m が「窓の壁」になり、
  // 階段の曲がり角を天井までの壁が横切っていた）
  // 見るのは、両端が柱だけ（壁の塗りが無い）で 2m を超える隙間だけ: 壁と壁の間の窓は今までどおり
  const sashLike = (): boolean => {
    if ((!betweenPosts && pad <= 4) || gap <= (pad > 4 ? 1000 : 2000) || (globalThis as { __NO_GAP_SASH_CHECK?: boolean }).__NO_GAP_SASH_CHECK) return true;
    const sorted = [...inBand].sort((a, b) => a.o - b.o);
    const groupsByOff: [number, number][][] = [];
    let lastO = -Infinity;
    for (const l of sorted) {
      if (l.o - lastO > 8) groupsByOff.push([]);
      lastO = l.o;
      groupsByOff[groupsByOff.length - 1].push([Math.max(gs, l.t0), Math.min(ge, l.t1)]);
    }
    const covs = groupsByOff.map((iv) => mergeIntervals(iv, 40));
    if (covs.some((c) => intervalsLength(c) >= gap * 0.6)) return true;
    for (let i = 0; i < covs.length; i++)
      for (let j = i + 1; j < covs.length; j++)
        for (const [a0, a1] of covs[i]) for (const [b0, b1] of covs[j]) if (Math.min(a1, b1) - Math.max(a0, b0) >= 40) return true;
    return false;
  };
  // 帯の中の平行線だけが根拠のものは確信度 0.7（柱と柱の間に家具の縁が入っただけのこともある → assemble の「弱い壁」で部屋と照合）
  if (infCover > gap * 0.5 || (bandCover > gap * 0.6 && offs.length >= 2 && spread >= 10 && sashLike())) {
    return { g, o, d, t0: gs, t1: ge, kind: 'window', confidence: infCover > gap * 0.5 ? 0.85 : 0.7 };
  }
  // 壁の面の線が開口を横切って続いている（ARCHITREND 等: 塗りの壁の切れ目＋外面・内面の線＝窓）
  const faceCover = (side: 1 | -1) =>
    intervalsLength(
      mergeIntervals(
        lines
          .filter((l) => Math.abs((l.o - o) * side - d / 2) <= Math.max(25, d * 0.3))
          .map((l) => [Math.max(gs, l.t0), Math.min(ge, l.t1)] as [number, number])
          .filter(([a, b]) => b > a),
        30,
      ),
    );
  const f1 = faceCover(1);
  const f2 = faceCover(-1);
  // 片方の面の線＋帯の中の線で窓とする組: 壁の面すれすれを通る 1 本の線は「面の線」と「帯の中の線」の両方に数えられる。
  // その 1 本が、等間隔に並ぶ平行線の列（階段の段の線）の 1 本なら、窓の線ではない
  // （事例04 4 階: 両側の壁の中の柱と柱の間を階段の段の線が通っていて、階段の途中に「壁＋引戸」ができ、階段が 2 つに切れていた）。
  // 列になっていない 1 本（造作の棚の前の線など）は今までどおり（事例09 1 階のペット室: 棚の所を分けると図面の 4.4 帖に合う）
  const faceAndBand = (side: 1 | -1): boolean => {
    if ((globalThis as { __NO_GAP_TWO_LINES?: boolean }).__NO_GAP_TWO_LINES) return true;
    const near = lines.filter((l) => Math.abs((l.o - o) * side - d / 2) <= Math.max(25, d * 0.3) && Math.min(l.t1, ge) - Math.max(l.t0, gs) > 0);
    const all = [...near, ...inBand];
    if (!all.length || new Set(all.map((l) => Math.round(l.o / 10))).size >= 2) return true;
    const L = all[0];
    // 両隣の同じ長さの線までの間隔（150〜330mm = 階段の踏面）
    const sibling = (dir: 1 | -1): number | null => {
      let best: number | null = null;
      for (const l of lines) {
        const dd = (l.o - L.o) * dir;
        if (dd < 150 || dd > 330) continue;
        if (Math.min(l.t1, ge) - Math.max(l.t0, gs) < gap * 0.8 || l.t0 < gs - 150 || l.t1 > ge + 150) continue;
        if (best == null || dd < best) best = dd;
      }
      return best;
    };
    const p1 = sibling(1);
    const p2 = sibling(-1);
    return !(p1 != null && p2 != null && Math.abs(p1 - p2) <= 15);
  };
  if ((f1 > gap * 0.7 && f2 > gap * 0.7) || (((f1 > gap * 0.7 && faceAndBand(1)) || (f2 > gap * 0.7 && faceAndBand(-1))) && bandCover > gap * 0.6 && (pad <= 4 || (offs.length >= 2 && spread >= 10)))) {
    return { g, o, d, t0: gs, t1: ge, kind: 'window', confidence: 0.65 };
  }
  return { g, o, d, t0: gs, t1: ge, kind: 'open', confidence: 0.5 };
}
