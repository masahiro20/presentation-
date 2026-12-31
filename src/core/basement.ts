/**
 * 地下階（1 階より下の階）の決まり。DOM・3D に依存しない。
 *
 * 階の番号: 1 = 1 階、0 = 地下 1 階、−1 = 地下 2 階（1 階から下へ 1 ずつ下がる。上下の階は番号の差が 1）。
 * 高さ: 1 階の床の高さは今までどおり（GL+500 など）。地下の床は、すぐ上の階の床から、その地下の階高だけ下。
 *
 * 地盤の決まり（3D・日照・断面で同じものを使う）:
 *  - 地下階のまわりは土で埋まっている。
 *  - 外に開く所（シャッター・外へ出る戸・外に面した窓）の前は、地下の床の高さの地面にする。
 *  - 車の出入口のある面を「低い側」とし、低い側から奥へ、地面が設計 GL まで上がる傾斜地として見せる。
 *    1 階だけが載る所（地下の無い所）は GL の宅盤にして、足りない分は擁壁で受ける。
 *  - 敷地の高低差がすでに入力されている（SiteLevels.terrain）ときは、その地形が優先。地下の壁と地面の取り合いだけを納める。
 */
import type { BuildingModel, Floor, OpeningKind, PlanSide, SiteData, SiteTerrain, TerrainPoint, Vec2 } from './types';
import { isHoleLoop, pointInPolygon } from './geometry';
import { polygonToRects, rectsMinus, splitSlants, type Rect } from './rects';
import { syncSkipFloors } from './skipFloor';

/** 地下の階か（1 階より下） */
export const isBasementLevel = (level: number): boolean => level < 1;

/** 階の呼び名: 1 → 「1階」、0 → 「地下1階」、−1 → 「地下2階」 */
export function floorName(level: number): string {
  return level >= 1 ? `${level}階` : `地下${1 - level}階`;
}

/**
 * 建物の規模の呼び名: 地上 2 階だけ → 「2階建て」、地下 1 階 ＋ 地上 2 階 → 「地下1階・地上2階建て」。
 * 階の数をそのまま数えると、地下つきの 2 階建てが「3階建て」になる。sep に ' ' を渡すと「2 階建て」
 */
export function storeysLabel(model: { floors: { level: number }[] } | number[], sep = ''): string {
  const levels = Array.isArray(model) ? model : model.floors.map((f) => f.level);
  const below = levels.filter(isBasementLevel).length;
  const above = Math.max(below ? 0 : 1, levels.length - below);
  return below ? `地下${sep}${below}${sep}階・地上${sep}${above}${sep}階建て` : `${above}${sep}階建て`;
}

/** 階の数の呼び名（見出し用）: 「3階」／地下つきは「地下1階＋2階」 */
export function floorCountLabel(model: { floors: { level: number }[] }): string {
  const below = model.floors.filter((f) => isBasementLevel(f.level)).length;
  return below ? `地下${below}階＋${model.floors.length - below}階` : `${model.floors.length}階`;
}

/** 階の短い呼び名: 1 → 「1F」、0 → 「B1F」 */
export function floorShort(level: number): string {
  return level >= 1 ? `${level}F` : `B${1 - level}F`;
}

/**
 * 文の中の「0階」「0 階」「-1階」を「地下1階」「地下2階」に直す（階の番号をそのまま並べて作ったお知らせ・点検の文に使う）。
 * 「10階」「2.0階」のような数字の一部は触らない
 */
export function basementWords(text: string): string {
  return text.replace(/(^|[^0-9０-９.,])(0|-[1-3]) ?階/g, (_m, pre: string, n: string) => `${pre}${floorName(parseInt(n, 10))}`);
}

/**
 * 点検の結果（木造の点検・建築の点検・読み取りの点数の内訳）の文の「0階」を「地下1階」に直す。地下が無ければそのまま返す。
 * 文の入っている欄（title・detail・reason・advice・notes）だけを見る
 */
export function basementIssueWords<T extends object>(model: { floors: Floor[] }, issues: T[]): T[] {
  if (!hasBasement(model)) return issues;
  for (const it of issues as Record<string, unknown>[]) {
    for (const k of ['title', 'detail', 'reason', 'advice', 'note'] as const) {
      const v = it[k];
      if (typeof v === 'string') it[k] = basementWords(v);
    }
    if (Array.isArray(it.notes)) it.notes = it.notes.map((v) => (typeof v === 'string' ? basementWords(v) : v));
  }
  return issues;
}

/** 地下の階（上から: 地下 1 階、地下 2 階…） */
export function basementFloors(model: { floors: Floor[] }): Floor[] {
  return model.floors.filter((f) => isBasementLevel(f.level)).sort((a, b) => b.level - a.level);
}

export function hasBasement(model: { floors: Floor[] }): boolean {
  return model.floors.some((f) => isBasementLevel(f.level));
}

/** 地面に建つ階（1 階。無ければいちばん下の階）。基礎・玄関・外構の基準 */
export function groundFloorOf<F extends { level: number }>(model: { floors: F[] }): F | undefined {
  return model.floors.find((f) => f.level === 1) ?? model.floors.slice().sort((a, b) => a.level - b.level)[0];
}

/**
 * 地下階のある建物の床の高さを決まりどおりに直す: 1 階の床の高さはそのまま、上の階は下から積み、地下は上の階から階高ぶん下げる。
 * いちばん下の階から積み直す処理（階高の入力・立面図の高さの反映）のあとに呼ぶ。そのとき地下の床が地面より上に来ているので、
 * その値を「1 階の床の高さ」として読み替える。floor1Mm を渡せば、その値を 1 階の床の高さにする。地下が無ければ何もしない（false）
 */
export function settleBasement(model: { floors: Floor[] }, floor1Mm?: number): boolean {
  const done = settleBasementFloors(model, floor1Mm);
  // スキップフロアの高さは下の階の床から。階高が変わったら、上の階の図の部屋の段差を入れ直す
  syncSkipFloors(model);
  return done;
}

function settleBasementFloors(model: { floors: Floor[] }, floor1Mm?: number): boolean {
  if (!hasBasement(model)) return false;
  const fl = model.floors.slice().sort((a, b) => a.level - b.level);
  model.floors.splice(0, model.floors.length, ...fl);
  const i1 = fl.findIndex((f) => f.level === 1);
  if (i1 < 0) return false;
  // 下から積み直された直後（いちばん下の床が地面より上）は、その高さが 1 階の床の高さ
  const floor1 = floor1Mm ?? (fl[0].elevation > 0 ? fl[0].elevation : fl[i1].elevation);
  fl[i1].elevation = floor1;
  for (let i = i1 + 1; i < fl.length; i++) fl[i].elevation = fl[i - 1].elevation + fl[i - 1].height;
  for (let i = i1 - 1; i >= 0; i--) fl[i].elevation = fl[i + 1].elevation - fl[i].height;
  return true;
}

/** 階の番号をまとめてずらす（屋根・庇・家具・面積表の階も一緒に） */
function shiftLevels(model: BuildingModel, delta: number): void {
  if (!delta) return;
  for (const f of model.floors) f.level += delta;
  if (model.roofPatches) model.roofPatches = model.roofPatches.map((p) => ({ ...p, level: p.level + delta }));
  if (model.wallPaints) model.wallPaints = model.wallPaints.map((p) => ({ ...p, level: p.level + delta }));
  if (model.canopies) model.canopies = model.canopies.map((c) => ({ ...c, level: c.level + delta }));
  if (model.furniture) model.furniture = model.furniture.map((f) => ({ ...f, level: f.level + delta }));
  const at = model.report?.areaTable;
  if (at) {
    const next: NonNullable<BuildingModel['report']['areaTable']> = {};
    for (const [k, v] of Object.entries(at)) {
      const lv = Number(k);
      // 階の番号でない欄（建築面積・延床・施工床）は、元の並びのまま写す（往復で同じ並びに戻る）
      if (Number.isFinite(lv)) next[lv + delta] = v as number;
      else (next as Record<string, number>)[k] = v as number;
    }
    model.report.areaTable = next;
  }
}

/**
 * 「この階は地下」: 指定の階（と、それより下の階）を地下にする。指定の階が地下 1 階になり、すぐ上の階が 1 階になる。
 * いちばん上の階は地下にできない（地上の階が無くなる）。変わらなければ false
 */
export function markBasement(model: BuildingModel, level: number): boolean {
  const top = Math.max(...model.floors.map((f) => f.level));
  if (!model.floors.some((f) => f.level === level) || level >= top || level === 0) return false;
  const floor1 = groundFloorOf(model)?.elevation ?? 500;
  // 立面図・3D から読んだ階高（1 階から上の順）: 地下になる階のぶんを外す（残すと、あとで旧 1 階の階高が新しい 1 階に当たる）
  const sh = model.heights?.storyHeights;
  if (sh && level >= 1) model.heights = { ...model.heights!, storyHeights: sh.slice(level) };
  shiftLevels(model, -level);
  const g = groundFloorOf(model);
  if (g) g.elevation = floor1;
  // 地下の床が地面より上に残っていると「下から積み直した直後」と読まれるので、先に下げておく
  for (const f of model.floors) if (isBasementLevel(f.level)) f.elevation = -1;
  // 立面図の地盤の線から読めていた地下の階高（読み込みのとき地下の階が無く、当てられなかった値）
  const bh = model.heights?.source === 'elevation' ? model.heights.basementHeight : undefined;
  const below = model.floors.filter((f) => isBasementLevel(f.level));
  if (bh && below.length === 1) {
    below[0].height = bh;
    if (bh > 2900) below[0].ceilingHeight = Math.max(below[0].ceilingHeight, bh - 500);
  }
  settleBasement(model);
  return true;
}

/** 地下の指定をやめる: いちばん下の階を 1 階に戻す。地下が無ければ false */
export function clearBasement(model: BuildingModel): boolean {
  if (!hasBasement(model)) return false;
  const floor1 = groundFloorOf(model)?.elevation ?? 500;
  const low = Math.min(...model.floors.map((f) => f.level));
  // 立面図・3D から読んだ階高（1 階から上の順）の前に、地上に戻る階の階高を足す
  const sh = model.heights?.storyHeights;
  if (sh) model.heights = { ...model.heights!, storyHeights: [...basementFloors(model).reverse().map((f) => f.height), ...sh] };
  shiftLevels(model, 1 - low);
  const fl = model.floors.slice().sort((a, b) => a.level - b.level);
  model.floors.splice(0, model.floors.length, ...fl);
  fl[0].elevation = floor1;
  for (let i = 1; i < fl.length; i++) fl[i].elevation = fl[i - 1].elevation + fl[i - 1].height;
  return true;
}

/** 地下の、外に開く所 */
export interface BasementOpen {
  level: number;
  wallId: string;
  openingId: string;
  /** car = 車の出入口（シャッター・ガレージの開口）／door = 外へ出る戸／window = 外に面した窓 */
  kind: 'car' | 'door' | 'window';
  /** 開口の両端（壁芯の上。図面座標 mm） */
  a: Vec2;
  b: Vec2;
  /** 外向き（単位ベクトル） */
  out: Vec2;
  /** 壁の厚み (mm) */
  thickness: number;
  /** 開口の下端（その階の床から mm） */
  sillMm: number;
  /** その階の床の高さ（GL から mm。負） */
  floorMm: number;
}

/** 地下の形と、地面との取り合いに要る値（図面座標 mm・GL からの mm） */
export interface BasementShape {
  /** 地下 1 階の床の高さ（GL から。負） */
  floorMm: number;
  /** 地下 1 階の外形（外壁芯。穴の輪は除く） */
  outline: Vec2[][];
  /** 地下 1 階の外形を、外壁の外面まで広げた四角の集まり（地面を張らない範囲） */
  rects: Rect[];
  /** 1 階だけが載る所（地下の無い所）の四角の集まり。GL の宅盤にする */
  upperOnly: Rect[];
  /** 外に開く所 */
  open: BasementOpen[];
  /** 低い側（車の出入口。無ければ外へ出る戸）の外向き。図面の辺に丸めたもの。外に開く所が窓だけ・無しなら null（敷地は平らのまま） */
  lowSide: PlanSide | null;
}

const SIDE_VEC: Record<PlanSide, Vec2> = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

export function sideVec(s: PlanSide): Vec2 {
  return SIDE_VEC[s];
}

function sideOf(v: Vec2): PlanSide {
  if (Math.abs(v.x) >= Math.abs(v.y)) return v.x >= 0 ? 'right' : 'left';
  return v.y >= 0 ? 'bottom' : 'top';
}

const openKind = (k: OpeningKind): BasementOpen['kind'] | null => (k === 'shutter' ? 'car' : k === 'door' || k === 'entrance' || k === 'open' ? 'door' : k === 'window' || k === 'sliding' ? 'window' : null);

/** 地下 1 階の外に開く所（外壁の開口のうち、外側が同じ階の部屋でないもの） */
export function basementOpenings(f: Floor): BasementOpen[] {
  const out: BasementOpen[] = [];
  const loops = f.outline.filter((l) => l.length >= 3 && !isHoleLoop(l, f.outline));
  for (const w of f.walls) {
    if (!w.exterior) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 1) continue;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const left = { x: -u.y, y: u.x };
    for (const o of f.openings) {
      if (o.wallId !== w.id || o.interior) continue;
      const kind = openKind(o.kind);
      if (!kind) continue;
      const mid = (o.t0 + o.t1) / 2;
      const c = { x: w.a.x + u.x * mid, y: w.a.y + u.y * mid };
      // 外向き: 壁の指定があればそれ。無ければ、外形の外に出る側
      let sg: 1 | -1 | 0 = w.outsideSign ?? 0;
      if (!sg) {
        const off = w.thickness / 2 + 300;
        const inL = loops.some((l) => pointInPolygon({ x: c.x + left.x * off, y: c.y + left.y * off }, l));
        const inR = loops.some((l) => pointInPolygon({ x: c.x - left.x * off, y: c.y - left.y * off }, l));
        sg = inL && !inR ? -1 : inR && !inL ? 1 : 0;
      }
      if (!sg) continue;
      const n = { x: left.x * sg, y: left.y * sg };
      // 外側が同じ階の部屋（ポーチ・中庭を除く屋内）なら、外に開く所ではない
      const probe = { x: c.x + n.x * (w.thickness / 2 + 300), y: c.y + n.y * (w.thickness / 2 + 300) };
      if (f.rooms.some((r) => r.type !== 'porch' && r.type !== 'balcony' && pointInPolygon(probe, r.polygon))) continue;
      out.push({
        level: f.level,
        wallId: w.id,
        openingId: o.id,
        kind,
        a: { x: w.a.x + u.x * o.t0, y: w.a.y + u.y * o.t0 },
        b: { x: w.a.x + u.x * o.t1, y: w.a.y + u.y * o.t1 },
        out: n,
        thickness: w.thickness,
        sillMm: o.sill,
        floorMm: f.elevation,
      });
    }
  }
  return out;
}

/** 地下 1 階の形と、外に開く所・低い側。地下が無ければ null */
export function basementShape(model: { floors: Floor[]; site?: SiteData }): BasementShape | null {
  const b1 = basementFloors(model)[0];
  if (!b1) return null;
  const outline = b1.outline.filter((l) => l.length >= 3 && !isHoleLoop(l, b1.outline));
  if (!outline.length) return null;
  const extT = Math.max(150, ...b1.walls.filter((w) => w.exterior).map((w) => w.thickness));
  const grow = (r: Rect, d: number): Rect => ({ minX: r.minX - d, minY: r.minY - d, maxX: r.maxX + d, maxY: r.maxY + d });
  const core = polygonToRects(splitSlants(outline));
  const rects = core.map((r) => grow(r, extT / 2));
  const g = groundFloorOf(model);
  const upperOutline = g && g !== b1 ? g.outline.filter((l) => l.length >= 3 && !isHoleLoop(l, g.outline)) : [];
  const upperOnly = upperOutline.length ? rectsMinus(polygonToRects(splitSlants(upperOutline)), core).filter((r) => r.maxX - r.minX > 300 && r.maxY - r.minY > 300) : [];
  const open = basementOpenings(b1);
  // 低い側: 車の出入口の幅がいちばん広い向き。車の出入口が無ければ、外へ出る戸の向き
  const width: Partial<Record<PlanSide, number>> = {};
  const pick = (kind: BasementOpen['kind']): PlanSide | null => {
    for (const k of Object.keys(width) as PlanSide[]) delete width[k];
    for (const o of open) if (o.kind === kind) width[sideOf(o.out)] = (width[sideOf(o.out)] ?? 0) + Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
    const best = (Object.entries(width) as [PlanSide, number][]).sort((p, q) => q[1] - p[1])[0];
    return best ? best[0] : null;
  };
  // 外に開く所が読めていないとき: 接道が分かっていれば、地下の外形にいちばん近い道路の側を低い側とみなす（掘り込みの車庫は道路から入る）
  const roadSide = (): PlanSide | null => {
    const site = model.site;
    if (!site?.roads.length) return null;
    const pts = outline.flat();
    const bb = { minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) };
    let best: PlanSide | null = null;
    let bd = Infinity;
    for (const r of site.roads) {
      const at = site.bounds?.[r.side];
      const d = at == null ? 5000 : r.side === 'left' ? bb.minX - at : r.side === 'right' ? at - bb.maxX : r.side === 'top' ? bb.minY - at : at - bb.maxY;
      if (d < bd - 1) {
        bd = d;
        best = r.side;
      }
    }
    return best;
  };
  const lowSide = pick('car') ?? pick('door') ?? roadSide();
  return { floorMm: b1.elevation, outline, rects, upperOnly, open, lowSide };
}

/** 地下の床と、その前の地面の差 (mm)。ガレージの土間は地面より少し高い（1 階のガレージと同じ） */
export const BASEMENT_APRON_DROP_MM = 40;
/** 傾斜のゆるさの下限: 高さの 2.5 倍の奥行（1:2.5）。地下が浅いときは、地下の奥の面より先まで坂を延ばす */
export const BASEMENT_SLOPE_RUN = 2.5;

/**
 * 地下階のある建物の、敷地の地形の雛形（敷地の高低差の入力が無いときに使う）:
 * 低い側（車の出入口の面）から手前は地下の床の高さで平ら、そこから奥へ 1:2.5 でまっすぐ上がって設計 GL に着き、その奥は GL で平ら。
 * 高さの基準（±0）は低い側の地面。道路は、低い側は ±0、奥は GL、両脇の辺は坂（側道）。
 * 低い側が決まらない（外に開く所が窓だけ・無し）なら、平らな地形（地下は地面の下に埋まり、窓の前だけ掘り下げる）
 */
export function basementTerrain(shape: BasementShape): SiteTerrain {
  const FAR = 80000;
  const xs = shape.rects.flatMap((r) => [r.minX, r.maxX]);
  const ys = shape.rects.flatMap((r) => [r.minY, r.maxY]);
  const box = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  const side = shape.lowSide;
  const G = Math.max(0, -shape.floorMm + BASEMENT_APRON_DROP_MM);
  if (!side || G < 300) {
    const pts: TerrainPoint[] = [];
    for (const x of [box.minX - FAR, box.maxX + FAR]) for (const y of [box.minY - FAR, box.maxY + FAR]) pts.push({ x, y, mm: 0 });
    return { points: pts, glMm: 0, padMm: 0 };
  }
  const d = SIDE_VEC[side];
  const horiz = d.x !== 0;
  // 低い側の面（地下の外壁の外面）の位置と、そこから外へ測った距離 s（mm。奥は負）
  const face = side === 'right' ? box.maxX : side === 'left' ? box.minX : side === 'bottom' ? box.maxY : box.minY;
  const run = G * BASEMENT_SLOPE_RUN;
  const a0 = (horiz ? box.minY : box.minX) - FAR;
  const a1 = (horiz ? box.maxY : box.maxX) + FAR;
  const at = (s: number, a: number): Vec2 => (horiz ? { x: face + d.x * s, y: a } : { x: a, y: face + d.y * s });
  const points: TerrainPoint[] = [];
  const row = (s: number, mm: number) => {
    for (const a of [a0, a1]) points.push({ ...at(s, a), mm });
  };
  row(FAR, 0);
  row(0, 0);
  row(-run, G);
  row(-run - FAR, G);
  // 道路の路面: 低い側は ±0、奥の辺は G、両脇の辺は坂（[左または上の端, 右または下の端]）
  const back: PlanSide = side === 'right' ? 'left' : side === 'left' ? 'right' : side === 'bottom' ? 'top' : 'bottom';
  const roads: SiteTerrain['roads'] = { [side]: [0, 0], [back]: [G, G] };
  const lowFirst = side === 'left' || side === 'top';
  for (const sd of horiz ? (['top', 'bottom'] as PlanSide[]) : (['left', 'right'] as PlanSide[])) roads[sd] = lowFirst ? [0, G] : [G, 0];
  return { points, glMm: G, roads, padMm: 0, datum: '低い側（車の出入口の前）の地面' };
}
