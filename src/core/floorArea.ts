/**
 * 階の床面積の数え方（図面の面積表・読み取りの点数・見積の拾いで共通）。
 * 吹抜・バルコニー・ポーチ・車庫は床面積に入れない。ただし「階段室の吹抜」（下の階の階段の真上にある小さな吹抜 ＝ 上の階で階段が着く所）は、
 * 図面の面積表でも床に数えられている（有元様邸の 3 階: 階段の上 8.28 ㎡ を吹抜と読んでいたが、面積表の 65.33 ㎡ はそれを含む）ので床に数える。
 */
import { floorName } from './basement';
import { openCourtyards } from './courtyard';
import { pointInPolygon } from './geometry';
import { excludedFromFloorArea, isSeparateGarage, type BuildingModel, type Floor, type Room } from './types';

/** 下の階の階段の真上にある小さな吹抜（12 ㎡ まで）で、その半分以上が階段に重なるもの */
export function isStairwellVoid(r: Room, below: Floor | undefined): boolean {
  if (r.type !== 'void' || !below || r.polygon.length < 3 || r.area <= 0 || r.area > 12) return false;
  const stairRooms = below.rooms.filter((s) => s.type === 'stairs' && s.polygon.length >= 3);
  const stairRects = below.stairs ?? [];
  if (!stairRooms.length && !stairRects.length) return false;
  const xs = r.polygon.map((p) => p.x);
  const ys = r.polygon.map((p) => p.y);
  const step = 100;
  let inVoid = 0;
  let inStair = 0;
  for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step)
    for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) {
      const p = { x, y };
      if (!pointInPolygon(p, r.polygon)) continue;
      inVoid++;
      if (stairRooms.some((s) => pointInPolygon(p, s.polygon)) || stairRects.some((s) => x >= s.minX && x <= s.maxX && y >= s.minY && y <= s.maxY)) inStair++;
    }
  return inVoid > 0 && inStair / inVoid >= 0.5;
}

const LOFT_NAME = /ロフト|ﾛﾌﾄ|LOFT|小屋裏|グルニエ/i;
/** 配管・ダクトの縦穴、または使えない空間（デッドスペース）。どちらも床として数えない */
const DEAD_NAME = /^(D\.?S\.?|ＤＳ|P\.?S\.?|ＰＳ|デッドスペース)$/i;

/**
 * 階の全部がロフト（小屋裏）か: 下に階があり、「ロフト」「小屋裏」と書いた区画があって、残りが吹抜・階段・収納・縦穴や使えない空間・屋外だけの階。
 * ロフトは延床面積に入れず、半分にして施工面積に入れる（御社の積算の実例: 延床は 1 階だけ、施工面積 ＝ 延床 ＋ 追加分 ＋ 吹抜 ＋ ロフトの半分）。
 * 寝室などのある階に書かれた「ロフト」は、その部屋の上にロフトがあるという印のことがあるので、名前だけでは外さない。
 * 切り替え: globalThis.__NO_LOFT_FLOOR
 */
export function isLoftFloor(f: Floor, floors: Floor[]): boolean {
  if ((globalThis as { __NO_LOFT_FLOOR?: boolean }).__NO_LOFT_FLOOR) return false;
  if (f.level < 2 || floors.some((x) => x.level > f.level) || !floors.some((x) => x.level === f.level - 1)) return false;
  if (!f.rooms.some((r) => LOFT_NAME.test(r.name))) return false;
  return f.rooms.every((r) => LOFT_NAME.test(r.name) || DEAD_NAME.test(r.name.trim()) || excludedFromFloorArea(r.type) || ['stairs', 'storage', 'closet'].includes(r.type));
}

/** ロフトの階で、ロフトとして数える区画（吹抜・階段・使えない空間は入れない）の面積 (㎡)。半分にする前の値 */
export const loftRoomsArea = (f: Floor): number =>
  f.rooms.filter((r) => !excludedFromFloorArea(r.type) && r.type !== 'stairs' && !DEAD_NAME.test(r.name.trim())).reduce((s, r) => s + r.area, 0);

/**
 * 階の床面積（㎡）: 部屋の面積の合計から吹抜・バルコニー・ポーチ・車庫を除く（階段室の吹抜は床に数える）。
 * 中庭の真上の「部屋ではない区画」（床も屋根も無い。3D と同じ判定 = courtyard.ts）は数えない
 */
export function floorAreaOf(f: Floor, floors: Floor[]): number {
  const k = floors.indexOf(f);
  if (k >= 0) {
    const opened = openCourtyards({ floors } as BuildingModel).floors;
    if (opened !== floors) {
      floors = opened;
      f = opened[k];
    }
  }
  if (isLoftFloor(f, floors)) return 0;
  const below = floors.find((x) => x.level === f.level - 1);
  return f.rooms.filter((r) => !excludedFromFloorArea(r.type) || isStairwellVoid(r, below)).reduce((s, r) => s + r.area, 0);
}

// ---------------------------------------------------------------------------------------------
// 延床・各階の床面積の「表示」（図面読込の画面・提案資料・図面の面積表・見積の拾い・MCP で共通）
// ---------------------------------------------------------------------------------------------
//
// 決まり:
//  1. 図面の面積表が読めていれば、その値（図面を描いた設計者の数字）を出す。形から数えた値は検算に使う。
//  2. 形から数える床面積に、吹抜・屋外（バルコニー・ポーチ・テラス・中庭・外構）は入れない。
//  3. 延床は必ず各階の合計（坪も、各階を小数 2 桁に丸めた合計。御社の図面の面積表と同じ足し方）。
//  4. ビルトイン車庫は、面積表がその階の床面積に入れているかどうかに合わせる。面積表が無いときは延床に入れ、「うち車庫」を出す
//     （見積の拾いは今までどおり: 車庫は床面積に入れず施工面積に）。
//  5. 読み込んだあとに方眼で形を変えたときは、面積表の値に変えた分を足す（面積表は読み込んだ図面の数字なので）。
//     変えた分は「同じ作り方どうし」で比べる: 方眼は 1 か所触るたびに壁から部屋を作り直し、その結果は読み取りのときと少し違う
//     （部屋名を直しただけで 1〜2㎡）。この「作り直しのくせ」は Floor.areaDrift にためて引き戻し、形を変えた分だけを数える。
//  6. 面積表が「延床面積」の行だけ（階別の行が無い 2 階建て以上）のときは、形から数えた延床と 3% 以内なら延床は面積表の値を出す
//     （階別は按分せず、形から数えた値のまま）。階別の行が 1 つだけ欠けているときは、延床 − ほかの階 で補う。

/** 1 ㎡ = 0.3025 坪 */
export const TSUBO_PER_M2 = 0.3025;
/** 面積表の値と形から数えた値が、この割合以上違えば社内の画面に差を出す */
export const AREA_MISMATCH = 0.03;
const round2 = (v: number) => Math.round(v * 100) / 100;
/** 坪（小数 2 桁） */
export const tsuboOf = (m2: number) => Math.round(m2 * TSUBO_PER_M2 * 100 + 1e-6) / 100;

/** 家の中に組み込まれた車庫（離れ・後付けの車庫、カーポートは別） */
const isBuiltinGarageRoom = (r: Room) => r.type === 'garage' && !isSeparateGarage(r);
/** その階のビルトイン車庫の面積 (㎡) */
export const builtinGarageArea = (f: Pick<Floor, 'rooms'>) => f.rooms.filter(isBuiltinGarageRoom).reduce((s, r) => s + r.area, 0);

export interface FloorAreaRow {
  level: number;
  /** 表示する床面積 (㎡) */
  area: number;
  /** 表示する坪（小数 2 桁） */
  tsubo: number;
  /** table = 図面の面積表の値／table-edited = 面積表の値に、読み込んだあと形を変えた分を足した値／count = 形から数えた値 */
  source: 'table' | 'table-edited' | 'count';
  /** 図面の面積表の値（読めていて、使えるとき） */
  table?: number;
  /** 形から数えた床面積 (㎡)。吹抜・屋外は入れない。車庫は garageIncluded のときだけ入る。方眼の作り直しのくせ（Floor.areaDrift）は引き戻してある */
  counted: number;
  /** この階のビルトイン車庫 (㎡) */
  garage: number;
  /** 表示する床面積に車庫が入っているか */
  garageIncluded: boolean;
  /** この階の吹抜（床面積に入れていない分） (㎡) */
  voids: number;
  /** この階の屋外（バルコニー・ポーチ・テラス・中庭・外構。床面積に入れていない分） (㎡) */
  outdoor: number;
  /** 形から数えた値 − 表示する値 (㎡) */
  diff: number;
  /** 面積表の値と形から数えた値が 3% 以上違う（社内の画面で知らせる） */
  mismatch: boolean;
  /** 読み込んだあと形を変えた分 (㎡)。source が table-edited のときだけ */
  edited?: number;
  /**
   * 読み込んだあと形を変えているが、面積表の値に足していない分 (㎡)。
   * 読み込んだときに面積表と 3% 以上違っていた階は、読み違いを直している途中とみなして面積表の値のままにする（黙って飲み込まず、社内の画面で知らせる）
   */
  editIgnored?: number;
  /** 面積表にこの階の値はあったが、形から数えた値と大きく違うので使わなかった値 (㎡) */
  tableRejected?: number;
}

export interface FloorAreaSummary {
  floors: FloorAreaRow[];
  /** 延床 (㎡) = 各階の合計（totalFromTable のときだけ、面積表の延床面積の値） */
  total: number;
  /** 延床の坪 = 各階の坪（小数 2 桁）の合計 */
  totalTsubo: number;
  /** 面積表に階別の行が無く「延床面積」の行だけが読めていて、延床だけ面積表の値を出している（階別は形から数えた値。合計は延床と少し違う） */
  totalFromTable?: boolean;
  /** すべての階が面積表の値か（table）、形から数えた値か（count）、混ざっているか（mixed） */
  source: 'table' | 'count' | 'mixed';
  /** 延床に入っているビルトイン車庫 (㎡) */
  garageIncluded: number;
  /** 延床に入っていないビルトイン車庫 (㎡) */
  garageExcluded: number;
  /** 延床に入っていない吹抜・屋外 (㎡) */
  voids: number;
  outdoor: number;
  /** 面積表の値と形から数えた値が 3% 以上違う階がある（または、面積表の値を使わなかった階がある） */
  mismatch: boolean;
}

type AreaModel = { floors: Floor[]; report?: { areaTable?: Record<number, number> & { build?: number; total?: number; const?: number }; areaCountAtRead?: Record<number, number> } };

/** 面積表の値を使う範囲: 表の中で足し算が合っていない値は、形から数えた値とこの割合以内のときだけ使う */
const TABLE_TRUST = 0.15;

/**
 * 延床・各階の床面積（表示用）。図面の面積表が読めていればその値、無ければ形から数えた値。
 * 面積表の値は、表の中で足し算が合っている（各階の合計 = 延床面積）か、形から数えた値と 15% 以内のときだけ使う（別の数字を拾った読み違いを使わない）。
 */
export function floorAreaSummary(model: AreaModel): FloorAreaSummary {
  // 中庭の真上の「部屋ではない区画」（床も屋根も無い）は、床面積にも吹抜・屋外の内訳にも入れない（floorAreaOf と同じ数え方。courtyard.ts）
  const floors = openCourtyards({ floors: model.floors.slice().sort((a, b) => a.level - b.level) } as BuildingModel).floors;
  const table = model.report?.areaTable ?? {};
  const atRead = model.report?.areaCountAtRead ?? {};
  const noSmall = !!(globalThis as { __NO_BASEMENT_AREA_ROW?: boolean }).__NO_BASEMENT_AREA_ROW;
  const levelKeys = Object.keys(table).filter((k) => /^-?\d+$/.test(k));
  // 階別の行の値は 5㎡ を超えるものだけ使う（別の小さな数字の読み違いを拾わない）。ただし地下の階は、車庫を床面積に入れない面積表だと
  // 階段まわりの数㎡だけになる（地下 1 階 4.17㎡ ＋ 1 階 ＋ 2 階 = 延床面積）。小さい値も足して表の足し算が合うときは、小さい値も設計者の数字として使う
  const sumAll = levelKeys.map((k) => table[Number(k)]).filter((v) => v > 0.5).reduce((s, v) => s + v, 0);
  const smallOk = !noSmall && table.total != null && levelKeys.some((k) => table[Number(k)] > 0.5 && table[Number(k)] <= 5) && Math.abs(sumAll - table.total) <= 0.03 + 0.01 * levelKeys.length;
  const minRow = smallOk ? 0.5 : 5;
  const levelVals = levelKeys.map((k) => table[Number(k)]).filter((v) => v > minRow);
  const selfConsistent = table.total != null && levelVals.length > 0 && Math.abs(levelVals.reduce((s, v) => s + v, 0) - table.total) <= 0.03 + 0.01 * levelVals.length;
  // 階別の行が 1 つだけ欠けている: 延床面積 − ほかの階 で補う（形から数えた値と 15% 以内のときだけ使う。下の trusted）。
  // 欠けているのが地下の階なら、補った値が小さくても使う（車庫を入れない面積表の地下は階段まわりだけ）
  const missing = floors.filter((f) => !(table[f.level] > minRow));
  const filled = new Map<number, number>();
  if (floors.length >= 2 && missing.length === 1 && table.total != null && table.total > 5) {
    const rest = round2(table.total - floors.filter((f) => f !== missing[0]).reduce((s, f) => s + table[f.level], 0));
    if (rest > (!noSmall && missing[0].level < 1 ? 0.5 : 5)) filled.set(missing[0].level, rest);
  }
  const parts = floors.map((f) => {
    const below = floors.find((x) => x.level === f.level - 1);
    // 方眼の作り直しのくせ（設計の変更ではない分）を引き戻して、読み込んだときと同じ数え方にそろえる
    const drift = (f.areaDrift?.self ?? 0) + (below?.areaDrift?.upper ?? 0);
    return {
      f,
      base: floorAreaOf(f, floors) - drift,
      garage: Math.max(0, builtinGarageArea(f) - (f.areaDrift?.garage ?? 0)),
      voids: f.rooms.filter((r) => r.type === 'void' && !isStairwellVoid(r, below)).reduce((s, r) => s + r.area, 0),
      outdoor: f.rooms.filter((r) => r.type !== 'void' && excludedFromFloorArea(r.type) && !isBuiltinGarageRoom(r)).reduce((s, r) => s + r.area, 0),
    };
  });
  // 面積表が「延床面積」の行だけ（階別の行が 1 つも無い 2 階建て以上）: 形から数えた延床と 3% 未満で合っていれば、延床は面積表の値。
  // 車庫は、入れた合計・入れない合計のうち面積表に近い方に合わせる。階別は按分せず、形から数えた値のまま（見積も今までどおり形から数える）
  let totalOnly: { total: number; garageIn: boolean } | null = null;
  if (floors.length >= 2 && levelVals.length === 0 && table.total != null && table.total > 5) {
    const t = table.total;
    const noG = parts.reduce((s, p) => s + p.base, 0);
    const garage = parts.reduce((s, p) => s + p.garage, 0);
    const garageIn = !(garage > 0.5 && Math.abs(noG - t) < Math.abs(noG + garage - t));
    if (Math.abs(noG + (garageIn ? garage : 0) - t) / t < AREA_MISMATCH) totalOnly = { total: t, garageIn };
  }
  const rows = parts.map(({ f, base, garage, voids, outdoor }): FloorAreaRow => {
    // 平屋で階別の行が無く「延床面積」だけの面積表は、その値を 1 階の値として使う
    const raw = table[f.level] > minRow ? table[f.level] : filled.has(f.level) ? filled.get(f.level) : floors.length === 1 && table.total != null && table.total > 5 ? table.total : undefined;
    if (raw == null) {
      // 面積表が無い: 形から数える。ビルトイン車庫は延床に入れる（内訳に「うち車庫」）。
      // 延床面積だけ読めた面積表が車庫を入れていないときは、階別にも入れない
      const garageIncluded = garage > 0 && (totalOnly?.garageIn ?? true);
      const counted = base + (garageIncluded ? garage : 0);
      const area = round2(counted);
      return { level: f.level, area, tsubo: tsuboOf(area), source: 'count', counted, garage, garageIncluded, voids, outdoor, diff: 0, mismatch: false };
    }
    // 面積表と比べる相手は、読み込んだときに数えた値（読み込んだあと形を大きく変えても、車庫の扱い・面積表を使うかどうかが変わらないように）
    const base0 = atRead[f.level];
    const ref = base0 ?? base;
    // 面積表が車庫をこの階の床面積に入れているか: 入れた値・入れない値のうち、面積表に近い方
    const garageIncluded = garage > 0.5 && Math.abs(ref + garage - raw) < Math.abs(ref - raw);
    const g = garageIncluded ? garage : 0;
    const counted = base + g;
    // 延床 − ほかの階 で補った値は、表の足し算では確かめられないので、形から数えた値と近いときだけ使う。
    // 読み込んだときに大きく違っていても、読み違いを直して近づけば使う
    const trusted = (selfConsistent && !filled.has(f.level)) || Math.min(Math.abs(ref + g - raw), Math.abs(counted - raw)) / raw <= TABLE_TRUST;
    if (!trusted) {
      const c = base + garage;
      const area = round2(c);
      return { level: f.level, area, tsubo: tsuboOf(area), source: 'count', counted: c, garage, garageIncluded: garage > 0, voids, outdoor, diff: 0, mismatch: false, tableRejected: raw };
    }
    // 読み込んだあと形を変えた分（読み込んだときに数えた値との差）。
    //  - 読み込んだときに面積表と 3% 未満で合っていた階: 変えた分をそのまま足す（広げても狭めても。向きで分けない）
    //  - 読み込んだときに 3% 以上違っていた階: 読み違いを直している途中とみなして面積表の値のまま。変えた分は editIgnored に残して社内の画面で知らせる
    let area = raw;
    let source: FloorAreaRow['source'] = 'table';
    let edited: number | undefined;
    let editIgnored: number | undefined;
    if (base0 != null && Math.abs(base - base0) > 0.05) {
      if (Math.abs(base0 + g - raw) / raw < AREA_MISMATCH) {
        edited = round2(base - base0);
        area = round2(raw + edited);
        source = 'table-edited';
      } else editIgnored = round2(base - base0);
    }
    const diff = counted - area;
    return {
      level: f.level,
      area,
      tsubo: tsuboOf(area),
      source,
      table: raw,
      counted,
      garage,
      garageIncluded,
      voids,
      outdoor,
      diff,
      mismatch: source === 'table' && Math.abs(diff) / area >= AREA_MISMATCH,
      ...(edited != null ? { edited } : {}),
      ...(editIgnored != null ? { editIgnored } : {}),
    };
  });
  const sum = (pick: (r: FloorAreaRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  const tableRows = rows.filter((r) => r.source !== 'count').length;
  const total = totalOnly ? round2(totalOnly.total) : round2(sum((r) => r.area));
  const totalTsubo = totalOnly ? tsuboOf(totalOnly.total) : round2(sum((r) => r.tsubo));
  return {
    floors: rows,
    total,
    totalTsubo,
    ...(totalOnly ? { totalFromTable: true } : {}),
    source: rows.length > 0 && tableRows === rows.length ? 'table' : tableRows === 0 ? 'count' : 'mixed',
    garageIncluded: round2(sum((r) => (r.garageIncluded ? r.garage : 0))),
    garageExcluded: round2(sum((r) => (r.garageIncluded ? 0 : r.garage))),
    voids: round2(sum((r) => r.voids)),
    outdoor: round2(sum((r) => r.outdoor)),
    mismatch: rows.some((r) => r.mismatch || r.tableRejected != null),
  };
}

/** 読み込んだときに形から数えた各階の床面積（車庫を除く）。あとで形を変えたかどうかの基準に、読み取りの最後で report に残す */
export function areaCountOf(floors: Floor[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const f of floors) out[f.level] = round2(floorAreaOf(f, floors));
  return out;
}

/** 表示する床面積の出どころ（社内の画面・社内の書類に添える短い言葉） */
export function areaSourceLabel(s: Pick<FloorAreaSummary, 'source' | 'floors' | 'totalFromTable'>): string {
  if (s.totalFromTable) return '図面の面積表の延床面積（階別は形から数えた値）';
  if (s.source === 'count') return '形から数えた値';
  const edited = s.floors.some((r) => r.source === 'table-edited');
  if (s.source === 'mixed') return '図面の面積表（面積表に無い階は形から数えた値）';
  return edited ? '図面の面積表に、読み込んだあと変えた分を足した値' : '図面の面積表';
}

/**
 * 延床の 1 行（図面読込の画面の見出し）。面積表の値なら小数 2 桁、形から数えた値なら「約」。
 * 車庫は、延床に入れていれば「うち車庫」、入れていなければ「車庫は含まず」と書く
 */
export function totalAreaLine(s: FloorAreaSummary): string {
  const fromTable = s.source === 'table' || !!s.totalFromTable;
  const head = fromTable ? `延床 ${s.totalTsubo.toFixed(2)}坪（${s.total.toFixed(2)}㎡・${areaSourceLabel(s)}` : `延床 約${s.totalTsubo.toFixed(1)}坪（${s.total.toFixed(1)}㎡${s.source === 'mixed' ? `・${areaSourceLabel(s)}` : ''}`;
  const garage = s.garageIncluded > 0.5 ? `・うち車庫 ${s.garageIncluded.toFixed(1)}㎡` : s.garageExcluded > 0.5 ? `・車庫 ${s.garageExcluded.toFixed(1)}㎡ は含まず` : '';
  return `${head}${garage}）`;
}

/**
 * 面積表の値と形から数えた値が 3% 以上違う階の説明（社内の画面・社内の書類）。
 * 差と、床面積に数えていない所（車庫・吹抜・屋外）を出す。部屋の種類の読み違い（屋外や車庫を部屋に、またはその逆）を見つける手がかり。
 * 面積表の値が形から数えた値と大きく違って使わなかった階（rejected）、
 * 読み込んだあと形を変えたのに面積表の値のままにしている階（edit-ignored）も知らせる
 */
export function areaMismatchLines(s: FloorAreaSummary): { level: number; text: string; kind: 'mismatch' | 'rejected' | 'edit-ignored' }[] {
  const out: { level: number; text: string; kind: 'mismatch' | 'rejected' | 'edit-ignored' }[] = [];
  for (const r of s.floors) {
    if (r.tableRejected != null) out.push({ level: r.level, kind: 'rejected', text: `${floorName(r.level)}: 面積表の ${r.tableRejected.toFixed(2)}㎡ は、形から数えた ${r.counted.toFixed(2)}㎡ と大きく違うので使っていません（別の数字を読んだか、外形が読めていません）` });
    if (r.mismatch) {
      const left: string[] = [];
      if (r.garage > 0.05 && !r.garageIncluded) left.push(`車庫 ${r.garage.toFixed(1)}㎡`);
      if (r.voids > 0.05) left.push(`吹抜 ${r.voids.toFixed(1)}㎡`);
      if (r.outdoor > 0.05) left.push(`屋外 ${r.outdoor.toFixed(1)}㎡`);
      const pct = Math.round((Math.abs(r.diff) / r.area) * 100);
      const head = `${floorName(r.level)}: 面積表 ${r.area.toFixed(2)}㎡ に対して、形から数えると ${r.counted.toFixed(2)}㎡（${r.diff > 0 ? '＋' : '－'}${Math.abs(r.diff).toFixed(2)}㎡・${pct}%）`;
      const tail = `${left.length ? `床面積に数えていない所: ${left.join('・')}` : '床面積に数えていない吹抜・屋外・車庫はありません'}${r.garageIncluded ? `／車庫 ${r.garage.toFixed(1)}㎡ は床面積に入れています` : ''}`;
      out.push({ level: r.level, kind: 'mismatch', text: `${head}。${tail}` });
    }
    if (r.editIgnored != null) {
      const d = r.editIgnored;
      out.push({
        level: r.level,
        kind: 'edit-ignored',
        text: `${floorName(r.level)}: 読み込んだあと、形を ${d > 0 ? '＋' : '－'}${Math.abs(d).toFixed(2)}㎡ 変えています。読み込んだときに面積表と 3% 以上違っていた階なので、読み違いの直しとみなして、延床は面積表の ${r.area.toFixed(2)}㎡ のままです（間取りそのものを変えたときは、変えた分は延床に入っていません）`,
      });
    }
  }
  return out;
}

/**
 * 見積の拾いに使う、その階の床面積（面積表の値）。使わないときは null（今までどおり外形から数える）。
 * 使うのは、面積表の値が読めていて、形から数えた値との差が 3% 未満で、車庫を床面積に入れていない階だけ
 * （見積の決まり: 車庫は床面積に入れず施工面積に。差の大きい階は、読み違いか設計の変更か分からないので変えない）
 */
export function estimateFloorArea(r: FloorAreaRow | undefined): number | null {
  if (!r || r.source === 'count' || r.mismatch || r.garageIncluded) return null;
  return r.area;
}

/** 図面の面積表の建築面積（自動で数えた値から大きく外れない値だけ。見積の拾いと同じ範囲: 0.9〜1.5 倍） */
export function tableBuildArea(model: AreaModel, auto: number): number | null {
  const b = model.report?.areaTable?.build;
  return b != null && auto > 0 && b >= auto * 0.9 && b <= auto * 1.5 ? b : null;
}

// ---------------------------------------------------------------------------------------------
// 方眼の作り直しのくせ（設計の変更ではない分）を Floor.areaDrift にためる
// ---------------------------------------------------------------------------------------------

/**
 * 床面積に効く「設計」の指紋: 壁（位置・厚さ）・階段・部屋名の札（位置と、床面積に数える／吹抜／屋外／車庫の区分）。
 * 作り直しの前後でこれが同じなら、床面積の差は作り直しのくせ（部屋名を「洋室」から「寝室」に直す・窓を足す などは同じ指紋）
 */
export function areaDesignSignature(floor: Pick<Floor, 'walls' | 'stairs'>, labels: { x: number; y: number; type?: Room['type'] | null; garageKind?: string }[]): string {
  const cls = (t: Room['type'] | null | undefined) => (t == null ? 'c' : t === 'void' ? 'v' : t === 'garage' ? 'g' : excludedFromFloorArea(t) ? 'o' : 'c');
  const walls = floor.walls
    .map((w) => {
      const p = [Math.round(w.a.x), Math.round(w.a.y)];
      const q = [Math.round(w.b.x), Math.round(w.b.y)];
      const [s, e] = p[0] < q[0] || (p[0] === q[0] && p[1] <= q[1]) ? [p, q] : [q, p];
      return `${s[0]},${s[1]},${e[0]},${e[1]},${Math.round(w.thickness)}`;
    })
    .sort();
  const ls = labels.map((l) => `${Math.round(l.x)},${Math.round(l.y)},${cls(l.type)},${l.garageKind ?? ''}`).sort();
  return `${walls.join(';')}|${JSON.stringify(floor.stairs ?? [])}|${ls.join(';')}`;
}

/**
 * 方眼の作り直し 1 回ぶんの「くせ」を、作り直した階の areaDrift に足す。
 * self = その階の床面積の数え方が設計の変更なしに動いた分／upper = すぐ上の階の数え方（階段室の吹抜）が動いた分／garage = その階の車庫の面積が動いた分
 */
export function addAreaDrift(floor: Floor, prev: Floor['areaDrift'], d: { self: number; upper: number; garage: number }): void {
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  floor.areaDrift = { self: r3((prev?.self ?? 0) + d.self), upper: r3((prev?.upper ?? 0) + d.upper), garage: r3((prev?.garage ?? 0) + d.garage) };
}
