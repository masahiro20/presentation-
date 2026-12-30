/**
 * 上下階の重ね位置を、根拠の数で確かめる（parser/assemble の位置合わせの最後の検算）。
 *
 * 壁の重なりだけ・面積だけ・階段だけに頼ると、910 の格子に乗った家は「半間・1 間ずれた位置」や
 * 「たまたま面積が合う位置」も同じくらい良く見える。ここでは、上の階をずらした候補の位置ごとに、
 * 図面の描き方の決まりと建築の決まりを 1 つずつ「合う（○）／合わない（×）／この図面には無い」で確かめ、
 * ○ − × の多い候補を採る。今の位置より 2 つ以上多い候補が 1 つに決まるときだけ動かし、
 * 僅差のときは動かさずに「要確認」を返す（形を推測で確定しない）。
 *
 * 根拠の種類:
 *  - sheet   同じ用紙に横（縦）に並べた各階の図は、通りの位置がそろえて置いてある
 *  - area    各階の外形を重ねた面積が、面積表の建築面積と合う
 *  - stairs  読めている階段の範囲が、上下で同じ所に重なる
 *  - climb   下の階の直階段の昇り口から、上の階の直階段の降り口までが、住宅の階段の長さ（短すぎ・長すぎは昇れない）
 *  - arrive  下の階の昇り階段の真上は、上の階の床の中（外壁の外へ出ない）。上の階の降り階段の真下は、下の階の中
 *  - labels  上下に通る物の文字（階段・EV・PS・DS）が、上下の図で同じ位置にある
 *  - gridline 通り芯の記号（X1・Y3 など）が、上下の図で同じ通りにある
 *  - roof    上の階の図に描かれた下の階の屋根（外形）の塗りが、下の階の外形に重なる
 *  - void    吹抜の真下に、下の階の部屋がある（外へ出ない）
 *  - walls   上の階の壁が、下の階の壁にいちばん良く乗る
 *  - overhang 面積表の無い図面だけ: 上の階が下の階からはみ出す面積がいちばん小さい
 *
 * 座標は図面座標 mm（x 右・y 下）。画面に依らない計算だけ。
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import { distPointSegment, insideLoops, pointInPolygon, polygonArea, type BBox } from '../core/geometry';
import type { AlignEvidenceKind } from '../core/floorAlign';
import { normalizeText } from './labels';
import { readingOn } from './readingSwitches';
import { climbable, climbLength } from './straightRun';

export type { AlignEvidenceKind };

type FloorLike = Pick<Floor, 'level' | 'walls' | 'outline' | 'stairs' | 'rooms'>;

/** 位置合わせに使う 1 つの階の材料 */
export interface AlignSide {
  floor: FloorLike;
  /** その階の図面の文字（モデルの座標） */
  texts?: { str: string; x: number; y: number }[];
  /** 図のまわりの文字（通り芯の記号は寸法線の外に並ぶ。モデルの座標） */
  around?: { str: string; x: number; y: number }[];
  /** 用紙の上の位置: ページ・用紙の座標での図の範囲・用紙からモデルへの移動量（モデル = 用紙 + shift） */
  sheet?: { page: number; bbox: BBox; shift: Vec2 };
  /** その階の図に描かれた、壁の色でない塗り（上の階の図では、下の階の屋根を塗って示すことがある。モデルの座標） */
  fills?: Vec2[][];
}

export interface AlignCandidate {
  /** 上の階を今の位置から動かす量 */
  d: Vec2;
  /** 合う根拠 */
  yes: AlignEvidenceKind[];
  /** 合わない根拠（建築として成り立たない） */
  no: AlignEvidenceKind[];
  /** ○ − × */
  net: number;
  /** 上の階の壁が下の階の壁に乗る割合（同点のときの決め手・表示用） */
  fit: number;
  /** 建築面積との差（割合。面積表があるとき） */
  areaErr?: number;
}

export interface AlignVerdict {
  /** 今の位置 */
  current: AlignCandidate;
  /** 根拠のいちばん多い候補（今の位置がいちばんなら current と同じ） */
  best: AlignCandidate;
  /** 動かす量（今の位置より根拠が 2 つ以上多い候補が 1 つに決まるときだけ） */
  move: Vec2 | null;
  /** 決めきれない（今の位置より根拠の多い候補があるが僅差、または同じ数の候補が離れた所に並ぶ） */
  uncertain: boolean;
  /** この図面で確かめられた根拠の種類（どの候補にも当てはまらなかった物は入らない） */
  available: AlignEvidenceKind[];
  /** 今の位置と並ぶ・上回る、ほかの候補（根拠の多い順。多くても 3 つ） */
  rivals: AlignCandidate[];
}

export interface AlignJudgeOptions {
  /** 半間の格子（455 か 500）。候補はこの刻みで外形の重なる範囲いっぱいまで */
  grid?: number;
  /** 面積表の建築面積（㎡） */
  buildArea?: number;
  /** 建築面積の検算に使う外形: 動かさない階（この階より下のすべて）と、一緒に動く階（この階とその上）。省略時は lower / upper の外形 */
  fixedLoops?: Vec2[][];
  movingLoops?: Vec2[][];
  debug?: (line: string) => void;
}

const rectArea = (s: { minX: number; minY: number; maxX: number; maxY: number }) => Math.max(0, s.maxX - s.minX) * Math.max(0, s.maxY - s.minY);
const bboxOfLoops = (loops: Vec2[][]): BBox | null => {
  const pts = loops.flat();
  if (!pts.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
};

/** 外形（穴つき）を step mm の升目に塗った絵。升目の中心で内外を見る */
interface Raster {
  ox: number;
  oy: number;
  step: number;
  w: number;
  h: number;
  cells: Uint8Array;
  count: number;
}
function rasterize(loops: Vec2[][], ox: number, oy: number, step: number, bb: BBox): Raster {
  const x0 = Math.floor((bb.minX - ox) / step);
  const y0 = Math.floor((bb.minY - oy) / step);
  const w = Math.max(1, Math.ceil((bb.maxX - ox) / step) - x0);
  const h = Math.max(1, Math.ceil((bb.maxY - oy) / step) - y0);
  const cells = new Uint8Array(w * h);
  let count = 0;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const p = { x: ox + (x0 + i + 0.5) * step, y: oy + (y0 + j + 0.5) * step };
      if (loops.some((l) => l.length >= 3 && pointInPolygon(p, l))) {
        cells[j * w + i] = 1;
        count++;
      }
    }
  return { ox: ox + x0 * step, oy: oy + y0 * step, step, w, h, cells, count };
}
/** b を (dx, dy) 升だけ動かしたとき、a と重なる升の数 */
function rasterOverlap(a: Raster, b: Raster, dx: number, dy: number): number {
  const offX = Math.round((b.ox - a.ox) / a.step) + dx;
  const offY = Math.round((b.oy - a.oy) / a.step) + dy;
  let n = 0;
  for (let j = 0; j < b.h; j++) {
    const aj = j + offY;
    if (aj < 0 || aj >= a.h) continue;
    for (let i = 0; i < b.w; i++) {
      if (!b.cells[j * b.w + i]) continue;
      const ai = i + offX;
      if (ai < 0 || ai >= a.w) continue;
      if (a.cells[aj * a.w + ai]) n++;
    }
  }
  return n;
}

/**
 * 上の階の壁が下の階の壁に乗る割合を、ずらし量ごとに速く求める（core/floorAlign の wallFitRatio と同じ数え方:
 * 上の階の壁を 300mm おきの点にし、下の階の壁から 60mm 以内なら乗っている。外壁の点は 2 倍）。
 * 候補が数百あるので、下の階の壁を升目に引いておき、点の近くの壁だけを見る
 */
function wallFitter(lower: FloorLike, upper: FloorLike, tol = 60): (d: Vec2) => number {
  const cell = 500;
  const buckets = new Map<string, { a: Vec2; b: Vec2 }[]>();
  for (const q of lower.walls) {
    const x0 = Math.floor((Math.min(q.a.x, q.b.x) - tol) / cell);
    const x1 = Math.floor((Math.max(q.a.x, q.b.x) + tol) / cell);
    const y0 = Math.floor((Math.min(q.a.y, q.b.y) - tol) / cell);
    const y1 = Math.floor((Math.max(q.a.y, q.b.y) + tol) / cell);
    // 斜めの長い壁でも升の数が膨らまないよう、枠の中の升のうち壁から近い升だけに入れる
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const c = { x: (cx + 0.5) * cell, y: (cy + 0.5) * cell };
        if (distPointSegment(c, q.a, q.b) > cell * 0.71 + tol) continue;
        const k = `${cx},${cy}`;
        const arr = buckets.get(k);
        if (arr) arr.push(q);
        else buckets.set(k, [q]);
      }
  }
  const pts: { x: number; y: number; wt: number }[] = [];
  let total = 0;
  for (const w of upper.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 100) continue;
    const n = Math.max(2, Math.round(L / 300));
    const wt = w.exterior ? 2 : 1;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      pts.push({ x: w.a.x + (w.b.x - w.a.x) * t, y: w.a.y + (w.b.y - w.a.y) * t, wt });
      total += wt;
    }
  }
  return (d: Vec2) => {
    if (!total) return 0;
    let hit = 0;
    for (const q of pts) {
      const p = { x: q.x + d.x, y: q.y + d.y };
      const arr = buckets.get(`${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`);
      if (!arr) continue;
      for (const w of arr)
        if (distPointSegment(p, w.a, w.b) <= tol) {
          hit += q.wt;
          break;
        }
    }
    return hit / total;
  };
}

/** 上下に通る物の文字（階段・EV・PS・DS）の種類。それ以外は null */
function verticalLabelKind(raw: string): string | null {
  const s = normalizeText(raw).replace(/\s/g, '');
  if (/^階段(室)?$/.test(s)) return 'stair';
  if (/^(EV|ELV|エレベーター|ホームエレベーター)$/i.test(s)) return 'ev';
  if (/^(PS|EPS|DS)$/i.test(s)) return s.toUpperCase();
  return null;
}
/** 通り芯の記号（X1・Y3 など）: 軸と名前。それ以外は null */
function gridlineLabel(raw: string): { axis: 'x' | 'y'; name: string } | null {
  const s = normalizeText(raw).replace(/\s/g, '').toUpperCase();
  const m = /^([XY])(\d{1,2})$/.exec(s);
  return m ? { axis: m[1] === 'X' ? 'x' : 'y', name: s } : null;
}

/** 同じ階段と見てよい組の候補（下の階は昇り、上の階は降りを優先。flags の無い読み取りは全部） */
function stairPairs(lower: FloorLike, upper: FloorLike): [Stair, Stair][] {
  const los = lower.stairs.filter((s) => s.goesUp).length ? lower.stairs.filter((s) => s.goesUp) : lower.stairs;
  const ups = upper.stairs.filter((s) => !s.goesUp).length ? upper.stairs.filter((s) => !s.goesUp) : upper.stairs;
  const out: [Stair, Stair][] = [];
  for (const a of los) for (const b of ups) out.push([a, b]);
  return out;
}

/** 矩形のうち、外形（穴つき）の内側にある割合（0〜1。150mm の升目で数える） */
function rectInside(r: { minX: number; minY: number; maxX: number; maxY: number }, loops: Vec2[][], d: Vec2 = { x: 0, y: 0 }): number {
  const nx = Math.max(2, Math.round((r.maxX - r.minX) / 150));
  const ny = Math.max(2, Math.round((r.maxY - r.minY) / 150));
  let hit = 0;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const p = { x: r.minX + ((i + 0.5) / nx) * (r.maxX - r.minX) + d.x, y: r.minY + ((j + 0.5) / ny) * (r.maxY - r.minY) + d.y };
      if (insideLoops(p, loops)) hit++;
    }
  return hit / (nx * ny);
}

/**
 * 上の階（upper）を下の階（lower）に重ねる位置を、根拠の数で確かめる。
 * 今の位置（動かさない）と、半間刻みでずらした候補・階段や文字がぴったり重なる候補を比べる。
 */
export function judgeFloorAlign(lower: AlignSide, upper: AlignSide, opts: AlignJudgeOptions = {}): AlignVerdict {
  const grid = opts.grid && opts.grid > 100 ? opts.grid : 455;
  const lf = lower.floor;
  const uf = upper.floor;
  const zero: AlignCandidate = { d: { x: 0, y: 0 }, yes: [], no: [], net: 0, fit: 0 };
  const none: AlignVerdict = { current: zero, best: zero, move: null, uncertain: false, available: [], rivals: [] };
  // 地下の階（番号 0 以下）に 1 階を重ねる位置は見ない: 地下の図は 1 階の外形を重ねて描くことが多く、面積表の建築面積にも入らない。
  // 地下と 1 階は、斜めの壁も含めた壁の重なり（assemble の alignByWallRaster）で決めている
  if (lf.level < 1) return none;
  const lb = bboxOfLoops(lf.outline);
  const ub = bboxOfLoops(uf.outline);
  if (!lb || !ub) return none;

  // ── 候補: 半間刻みで、上の階の外形の枠が下の階の枠に半分以上重なる範囲いっぱい ──
  const small = Math.min(rectArea(lb), rectArea(ub));
  const overlapOk = (d: Vec2) => {
    const ix = Math.min(lb.maxX, ub.maxX + d.x) - Math.max(lb.minX, ub.minX + d.x);
    const iy = Math.min(lb.maxY, ub.maxY + d.y) - Math.max(lb.minY, ub.minY + d.y);
    return ix > 0 && iy > 0 && ix * iy >= small * 0.5;
  };
  const key = (d: Vec2) => `${Math.round(d.x)},${Math.round(d.y)}`;
  const cands = new Map<string, Vec2>();
  const add = (d: Vec2) => {
    const q = { x: Math.round(d.x) || 0, y: Math.round(d.y) || 0 };
    if (overlapOk(q) || (!q.x && !q.y)) cands.set(key(q), q);
  };
  add({ x: 0, y: 0 });
  const kx0 = Math.ceil((lb.minX - ub.maxX) / grid);
  const kx1 = Math.floor((lb.maxX - ub.minX) / grid);
  const ky0 = Math.ceil((lb.minY - ub.maxY) / grid);
  const ky1 = Math.floor((lb.maxY - ub.minY) / grid);
  for (let kx = kx0; kx <= kx1; kx++) for (let ky = ky0; ky <= ky1; ky++) add({ x: kx * grid, y: ky * grid });
  // 階段の角どうし・上下に通る物の文字どうしがぴったり重なる位置（格子に乗っていない図面のため）
  const pairs = stairPairs(lf, uf);
  for (const [a, b] of pairs) {
    for (const ex of [a.minX - b.minX, a.maxX - b.maxX]) for (const ey of [a.minY - b.minY, a.maxY - b.maxY]) add({ x: ex, y: ey });
  }
  const vl = (t: AlignSide['texts']) => (t ?? []).map((q) => ({ kind: verticalLabelKind(q.str), x: q.x, y: q.y })).filter((q): q is { kind: string; x: number; y: number } => !!q.kind);
  const lLabels = vl(lower.texts);
  const uLabels = vl(upper.texts);
  for (const a of lLabels) for (const b of uLabels) if (a.kind === b.kind) add({ x: Math.round((a.x - b.x) / 5) * 5, y: Math.round((a.y - b.y) / 5) * 5 });

  // ── 根拠ごとの確かめ（null = この図面には無い） ──
  // sheet: 同じ用紙に横に並べた図は上下の位置（y）が、縦に並べた図は左右の位置（x）がそろえて置いてある
  let sheetAxis: 'x' | 'y' | null = null;
  if (lower.sheet && upper.sheet && lower.sheet.page === upper.sheet.page) {
    const a = lower.sheet.bbox;
    const b = upper.sheet.bbox;
    const sepX = a.maxX <= b.minX || b.maxX <= a.minX;
    const sepY = a.maxY <= b.minY || b.maxY <= a.minY;
    if (sepX && !sepY) sheetAxis = 'y';
    else if (sepY && !sepX) sheetAxis = 'x';
  }
  const sheetOk = (d: Vec2): boolean | null => {
    if (!sheetAxis || !lower.sheet || !upper.sheet) return null;
    const rel = upper.sheet.shift[sheetAxis] + d[sheetAxis] - lower.sheet.shift[sheetAxis];
    return Math.abs(rel) <= 100;
  };

  // area: 外形を升目（半間の 1/5）に塗って、重ねた面積を面積表の建築面積と比べる
  const step = grid / 5;
  const fixedLoops = opts.fixedLoops ?? lf.outline;
  const movingLoops = opts.movingLoops ?? uf.outline;
  let rasA: Raster | null = null;
  let rasB: Raster | null = null;
  const fb = bboxOfLoops(fixedLoops);
  const mb = bboxOfLoops(movingLoops);
  if (fb && mb) {
    rasA = rasterize(fixedLoops, lb.minX, lb.minY, step, fb);
    rasB = rasterize(movingLoops, lb.minX, lb.minY, step, mb);
  }
  const cellM2 = (step * step) / 1e6;
  const unionAt = (d: Vec2): number | null => {
    if (!rasA || !rasB) return null;
    return (rasA.count + rasB.count - rasterOverlap(rasA, rasB, Math.round(d.x / step), Math.round(d.y / step))) * cellM2;
  };
  const build = opts.buildArea != null && opts.buildArea > 5 ? opts.buildArea : null;
  const areaErrAt = (d: Vec2): number | null => {
    if (build == null) return null;
    const u = unionAt(d);
    return u == null ? null : Math.abs(u - build) / build;
  };
  // 面積表の値は CAD が同じ形から出した数字なので、正しい位置なら端数まで合う（0.6% = 80 ㎡ で 0.5 ㎡ 以内）
  const AREA_TOL = 0.006;

  // stairs: 読めている階段どうしが重なる（小さいほうの 9 割以上が、相手の範囲に入る。片方が切れ端でもよい）
  // stairMustMeet: 1 階の図は昇り始め、2 階の図は降り口の側だけが切断線まで描かれるので、曲がり階段（かね折れ）と直の列は 9 割は重ならない。
  // 上下とも階段が 1 つずつの家で、曲がりの角（外側の 2 辺）がそろい、上の階の列の幅いっぱいが下の階の階段に載れば、同じ階段とみる
  const one = pairs.length === 1 && readingOn('stairMustMeet') ? pairs[0] : null;
  const cornerMeets = (d: Vec2): boolean => {
    if (!one || (one[0].kind === 'straight') === (one[1].kind === 'straight')) return false;
    const [a, b] = one;
    const dx = Math.min(Math.abs(a.minX - b.minX - d.x), Math.abs(a.maxX - b.maxX - d.x));
    const dy = Math.min(Math.abs(a.minY - b.minY - d.y), Math.abs(a.maxY - b.maxY - d.y));
    const ix = Math.min(a.maxX, b.maxX + d.x) - Math.max(a.minX, b.minX + d.x);
    const iy = Math.min(a.maxY, b.maxY + d.y) - Math.max(a.minY, b.minY + d.y);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    return dx <= 60 && dy <= 60 && ix > 0 && iy > 0 && (w < h ? ix / w >= 0.9 && iy / h >= 0.3 : iy / h >= 0.9 && ix / w >= 0.3);
  };
  /** 上下の階段が 1 か所も重ならない位置（階段がつながらない） */
  const stairsApart = (d: Vec2): boolean => {
    if (!one) return false;
    const [a, b] = one;
    return Math.min(a.maxX, b.maxX + d.x) <= Math.max(a.minX, b.minX + d.x) || Math.min(a.maxY, b.maxY + d.y) <= Math.max(a.minY, b.minY + d.y);
  };
  const stairsOk = (d: Vec2): boolean | null => {
    if (!pairs.length) return null;
    if (cornerMeets(d)) return true;
    for (const [a, b] of pairs) {
      const ix = Math.min(a.maxX, b.maxX + d.x) - Math.max(a.minX, b.minX + d.x);
      const iy = Math.min(a.maxY, b.maxY + d.y) - Math.max(a.minY, b.minY + d.y);
      if (ix <= 0 || iy <= 0) continue;
      const m = Math.min(rectArea(a), rectArea(b));
      if (m > 0 && (ix * iy) / m >= 0.9) return true;
    }
    return false;
  };

  // climb: 切断線で短い直階段どうしは、910 の格子のどの位置でも「小さいほうが相手の範囲に入る」ので、重なりだけでは決まらない。
  // 昇り口（下の階）から降り口（上の階）までの踏面の枚数で確かめる。元の動きに戻す切り替え: globalThis.__NO_ALIGN_CLIMB
  const climbPairs = (globalThis as { __NO_ALIGN_CLIMB?: boolean }).__NO_ALIGN_CLIMB ? [] : pairs.filter(([a, b]) => pairs.length === 1 && a.kind === 'straight' && b.kind === 'straight');
  const climbOk = (d: Vec2): boolean | null => {
    let seen = false;
    for (const [a, b] of climbPairs) {
      // 通りが合わない位置も「昇れない」（口が向かい合い、段の間隔が読めている組だけを見る）
      const at = climbLength(a, b, { x: (a.minX + a.maxX - b.minX - b.maxX) / 2, y: (a.minY + a.maxY - b.minY - b.maxY) / 2 });
      if (at == null) continue;
      seen = true;
      const t = climbLength(a, b, d);
      if (t != null && climbable(t)) return true;
    }
    return seen ? false : null;
  };

  // arrive: 下の階の昇り階段の真上は上の階の床の中。上の階の降り階段の真下は下の階の中（外階段は扱わない = 外形の中の階段だけ）
  const upStairs = lf.stairs.filter((s) => s.goesUp && rectInside(s, lf.outline) >= 0.9);
  const dnStairs = uf.stairs.filter((s) => !s.goesUp && rectInside(s, uf.outline) >= 0.9);
  const arriveOk = (d: Vec2): boolean | null => {
    if (!upStairs.length && !dnStairs.length) return null;
    const back = { x: -d.x, y: -d.y };
    for (const s of upStairs) if (rectInside(s, uf.outline, back) < 0.9) return false;
    for (const s of dnStairs) if (rectInside(s, lf.outline, d) < 0.9) return false;
    return true;
  };

  // labels: 上下に通る物の文字が同じ位置（120mm 以内。CAD は階段・EV を上下の階へ写して描くので、文字も同じ所に来る）
  const labelKinds = new Set(lLabels.map((q) => q.kind).filter((k) => uLabels.some((q) => q.kind === k)));
  const labelsOk = (d: Vec2): boolean | null => {
    if (!labelKinds.size) return null;
    for (const a of lLabels) for (const b of uLabels) if (a.kind === b.kind && Math.hypot(a.x - (b.x + d.x), a.y - (b.y + d.y)) <= 120) return true;
    return false;
  };

  // gridline: 通り芯の記号（X は左右の位置、Y は上下の位置が同じ通り）
  const gl = (t: AlignSide['texts']) => (t ?? []).map((q) => ({ g: gridlineLabel(q.str), x: q.x, y: q.y })).filter((q): q is { g: { axis: 'x' | 'y'; name: string }; x: number; y: number } => !!q.g);
  // 記号は寸法線の外（建物から数 m）に並ぶので、図のまわりの文字も見る。同じ紙に別の階の図があって同じ名前が離れた 2 か所にあるものは使わない
  const gridOf = (side: AlignSide) => {
    const own = gl(side.texts);
    if ((globalThis as { __NO_GRID_AROUND?: boolean }).__NO_GRID_AROUND || !side.around?.length) return own;
    const all = [...own, ...gl(side.around)];
    return all.filter((q) => all.every((o) => o.g.name !== q.g.name || Math.abs(o[o.g.axis] - q[q.g.axis]) <= 60));
  };
  const lGrid = gridOf(lower);
  const uGrid = gridOf(upper);
  const gridNames = { x: new Set<string>(), y: new Set<string>() };
  for (const a of lGrid) if (uGrid.some((b) => b.g.name === a.g.name)) gridNames[a.g.axis].add(a.g.name);
  // 両方の向きで 3 本以上の通りが、同じ 1 つのずれでそろうとき: 設計者が付けた通りの名前なので、その位置が答え。
  // 階段・壁の重なりは 910 の格子の別の位置でも合ってしまうので、根拠 3 つ分に数える
  const gridShift = ((): Vec2 | null => {
    if (gridNames.x.size < 3 || gridNames.y.size < 3) return null;
    const one = (axis: 'x' | 'y'): number | null => {
      const ds = [...gridNames[axis]].map((name) => lGrid.find((q) => q.g.name === name)![axis] - uGrid.find((q) => q.g.name === name)![axis]);
      const m = ds.reduce((s, v) => s + v, 0) / ds.length;
      return ds.every((v) => Math.abs(v - m) <= 60) ? m : null;
    };
    const x = one('x');
    const y = one('y');
    return x == null || y == null ? null : { x, y };
  })();
  if (gridShift) {
    // 今の位置が通りに合っている（読み取りの数 cm の揺れ）なら動かす候補にしない
    if (Math.hypot(gridShift.x, gridShift.y) > 60) add(gridShift);
  }
  const gridlineOk = (d: Vec2): boolean | null => {
    // 両方の向きの記号が 2 つずつ以上あるときだけ（寸法の記号などの読み違いを根拠にしない）
    if (gridNames.x.size < 2 || gridNames.y.size < 2) return null;
    for (const axis of ['x', 'y'] as const) {
      let hit = 0;
      for (const name of gridNames[axis]) {
        const a = lGrid.filter((q) => q.g.name === name);
        const b = uGrid.filter((q) => q.g.name === name);
        if (a.some((p) => b.some((q) => Math.abs(p[axis] - (q[axis] + d[axis])) <= 60))) hit++;
      }
      if (hit < gridNames[axis].size) return false;
    }
    return true;
  };

  // roof: 上の階の図で、上の階の外形の外まで塗ってある面（下の階の屋根を塗って示す描き方）。
  // 塗りと上の階の外形を合わせた枠が、下の階の外形の枠と同じ大きさ（外壁の厚みの分だけ大きい）なら、その枠が下の階の位置
  let roofBox: BBox | null = null;
  {
    const outside = (upper.fills ?? [])
      .filter((poly) => poly.length >= 3)
      .map((poly) => bboxOfLoops([poly])!)
      .filter((b) => b.minX < ub.minX - 300 || b.maxX > ub.maxX + 300 || b.minY < ub.minY - 300 || b.maxY > ub.maxY + 300);
    if (outside.length) {
      const r = { minX: Math.min(ub.minX, ...outside.map((b) => b.minX)), minY: Math.min(ub.minY, ...outside.map((b) => b.minY)), maxX: Math.max(ub.maxX, ...outside.map((b) => b.maxX)), maxY: Math.max(ub.maxY, ...outside.map((b) => b.maxY)) };
      const dw = r.maxX - r.minX - (lb.maxX - lb.minX);
      const dh = r.maxY - r.minY - (lb.maxY - lb.minY);
      if (dw >= -60 && dw <= 300 && dh >= -60 && dh <= 300) roofBox = r;
    }
  }
  const roofShift = roofBox ? { x: (lb.minX + lb.maxX) / 2 - (roofBox.minX + roofBox.maxX) / 2, y: (lb.minY + lb.maxY) / 2 - (roofBox.minY + roofBox.maxY) / 2 } : null;
  if (roofShift) add(roofShift);
  const roofOk = (d: Vec2): boolean | null => (roofShift ? Math.abs(d.x - roofShift.x) <= 120 && Math.abs(d.y - roofShift.y) <= 120 : null);

  // void: 吹抜の真下に下の階の部屋がある（吹抜の 9 割以上が下の階の外形の中）
  const voids = uf.rooms.filter((r) => r.type === 'void' && r.polygon.length >= 3);
  const voidOk = (d: Vec2): boolean | null => {
    if (!voids.length) return null;
    for (const r of voids) {
      const pb = bboxOfLoops([r.polygon]);
      if (!pb) continue;
      const nx = Math.max(2, Math.round((pb.maxX - pb.minX) / 200));
      const ny = Math.max(2, Math.round((pb.maxY - pb.minY) / 200));
      let tot = 0;
      let hit = 0;
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const p = { x: pb.minX + ((i + 0.5) / nx) * (pb.maxX - pb.minX), y: pb.minY + ((j + 0.5) / ny) * (pb.maxY - pb.minY) };
          if (!pointInPolygon(p, r.polygon)) continue;
          tot++;
          if (insideLoops({ x: p.x + d.x, y: p.y + d.y }, lf.outline)) hit++;
        }
      if (tot && hit / tot < 0.9) return false;
    }
    return true;
  };

  // overhang（面積表の無い図面だけ）: 上の階が下の階からはみ出す面積
  let rasL: Raster | null = null;
  let rasU: Raster | null = null;
  if (build == null) {
    rasL = rasterize(lf.outline, lb.minX, lb.minY, step, lb);
    rasU = rasterize(uf.outline, lb.minX, lb.minY, step, ub);
  }
  const overhangAt = (d: Vec2): number | null => (rasL && rasU ? (rasU.count - rasterOverlap(rasL, rasU, Math.round(d.x / step), Math.round(d.y / step))) * cellM2 : null);

  // ── 候補ごとに集計 ──
  const fitAt = wallFitter(lf, uf);
  const list: (AlignCandidate & { over: number | null })[] = [];
  for (const d of cands.values()) {
    const yes: AlignEvidenceKind[] = [];
    const no: AlignEvidenceKind[] = [];
    const put = (k: AlignEvidenceKind, v: boolean | null, hard = false) => {
      if (v === true) yes.push(k);
      else if (v === false && hard) no.push(k);
    };
    put('sheet', sheetOk(d));
    const areaErr = areaErrAt(d);
    put('area', areaErr == null ? null : areaErr <= AREA_TOL);
    put('stairs', stairsOk(d), stairsApart(d));
    put('climb', climbOk(d), true);
    put('arrive', arriveOk(d), true);
    put('labels', labelsOk(d));
    put('gridline', gridlineOk(d));
    put('roof', roofOk(d));
    put('void', voidOk(d));
    list.push({ d, yes, no, net: 0, fit: fitAt(d), areaErr: areaErr ?? undefined, over: overhangAt(d) });
  }
  // walls・overhang は候補どうしを比べて決める（いちばん良い値から 0.03・1 ㎡ 以内）
  const fitTop = Math.max(...list.map((c) => c.fit));
  const overMin = list.some((c) => c.over != null) ? Math.min(...list.map((c) => c.over ?? Infinity)) : null;
  for (const c of list) {
    if (fitTop > 0.05 && c.fit >= fitTop - 0.03) c.yes.push('walls');
    if (overMin != null && c.over != null && c.over <= overMin + 1) c.yes.push('overhang');
    c.net = c.yes.length - c.no.length + (gridShift && c.yes.includes('gridline') ? 2 : 0);
  }
  const available = [...new Set(list.flatMap((c) => [...c.yes, ...c.no]))];
  const current = list.find((c) => !c.d.x && !c.d.y)!;
  // 根拠の多い順。同じ数なら壁の乗りの良い順、さらに同じなら動かす量の小さい順
  const order = (a: AlignCandidate, b: AlignCandidate) => b.net - a.net || b.fit - a.fit || Math.hypot(a.d.x, a.d.y) - Math.hypot(b.d.x, b.d.y);
  const sorted = list.slice().sort(order);
  if (opts.debug) {
    const sr = (st: Stair[]) => JSON.stringify(st.map((q) => [Math.round(q.minX), Math.round(q.minY), Math.round(q.maxX), Math.round(q.maxY), q.goesUp ? 'up' : 'dn']));
    opts.debug(`[align-evidence] ${uf.level}階 下の階の階段 ${sr(lf.stairs)} この階の階段 ${sr(uf.stairs)} 文字 ${JSON.stringify(lLabels.map((q) => [q.kind, Math.round(q.x), Math.round(q.y)]))} / ${JSON.stringify(uLabels.map((q) => [q.kind, Math.round(q.x), Math.round(q.y)]))} 用紙 ${sheetAxis ?? '-'}`);
    opts.debug(`[align-evidence] ${uf.level}階 塗り ${JSON.stringify((upper.fills ?? []).map((q) => { const b = bboxOfLoops([q])!; return [Math.round(b.minX), Math.round(b.minY), Math.round(b.maxX), Math.round(b.maxY), Math.round(Math.abs(polygonArea(q)) / 1e6)]; }))} 下の階の枠 ${JSON.stringify([lb.minX, lb.minY, lb.maxX, lb.maxY].map(Math.round))} 屋根 ${roofShift ? `${Math.round(roofShift.x)},${Math.round(roofShift.y)}` : '-'}`);
    opts.debug(`[align-evidence] ${uf.level}階 候補 ${list.length} 根拠 ${available.join(',')} 今=${current.yes.join('+') || '-'}${current.no.length ? ' ×' + current.no.join('+') : ''} (net ${current.net} fit ${current.fit.toFixed(2)})`);
    for (const c of sorted.slice(0, 8)) opts.debug(`[align-evidence]   d=(${c.d.x},${c.d.y}) net=${c.net} ${c.yes.join('+')}${c.no.length ? ' ×' + c.no.join('+') : ''} fit=${c.fit.toFixed(2)}${c.areaErr != null ? ` area=${(c.areaErr * 100).toFixed(2)}%` : ''}`);
  }
  // 今の位置から半間以内の候補は「今の位置」のうち（読み取りの数十 mm の揺れ）。離れた候補だけを相手にする
  const far = (a: AlignCandidate, b: AlignCandidate) => Math.max(Math.abs(a.d.x - b.d.x), Math.abs(a.d.y - b.d.y)) > grid * 0.6;
  const strip = (c: AlignCandidate): AlignCandidate => ({ d: c.d, yes: c.yes, no: c.no, net: c.net, fit: c.fit, areaErr: c.areaErr });
  const here = sorted.filter((c) => !far(c, current))[0] ?? current;
  // 今の位置で上下階の階段が重なっている（どちらの階の図からも読めた階段が 9 割以上重なる）のに、候補の位置では重ならないとき:
  // 階段は上下でつながる物なので、根拠の数が同じだけでは相手にしない（1 つ以上多いときだけ）。
  // 同じ間取りの 2 件で、壁の重なりの僅差（0.03 ちょうど）だけで片方が「決めきれない」になっていた。
  // 元の動きに戻す切り替え: globalThis.__NO_ALIGN_STAIR_ANCHOR
  const anchored = !(globalThis as { __NO_ALIGN_STAIR_ANCHOR?: boolean }).__NO_ALIGN_STAIR_ANCHOR && here.yes.includes('stairs');
  const rivals = sorted.filter((c) => far(c, current) && c.net >= here.net + (anchored && !c.yes.includes('stairs') ? 1 : 0));
  if (!rivals.length) return { current: strip(current), best: strip(current), move: null, uncertain: false, available, rivals: [] };
  // いちばん多い候補が 1 つに決まる（同じ数の候補が離れた所に無い）・今の位置より 2 つ以上多い・成り立たない点が無い → 動かす。
  // 今の位置と同じ数・1 つ違いの候補が離れた所にあるときは、動かさずに要確認
  const top = rivals[0];
  const unique = rivals.every((c) => c === top || c.net < top.net || !far(c, top));
  // 今の位置では階段がつながらず、候補ではつながるときは、1 つ多いだけで動かす（つながらない階段は建物として成り立たない）
  const need = here.no.includes('stairs') && top.yes.includes('stairs') ? 1 : 2;
  const decisive = unique && top.net - here.net >= need && top.no.length === 0;
  return {
    current: strip(current),
    best: strip(top),
    move: decisive ? { ...top.d } : null,
    uncertain: !decisive,
    available,
    rivals: rivals.slice(0, 3).map(strip),
  };
}

/** 動かす量を「右へ 910 mm・上へ 455 mm」の形に */
export function describeAlignShift(d: Vec2): string {
  return [d.x ? `${d.x > 0 ? '右' : '左'}へ ${Math.abs(Math.round(d.x)).toLocaleString()} mm` : '', d.y ? `${d.y > 0 ? '下' : '上'}へ ${Math.abs(Math.round(d.y)).toLocaleString()} mm` : ''].filter(Boolean).join('・');
}
