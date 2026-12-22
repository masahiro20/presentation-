/**
 * 家具の置き方の点検（形だけの計算。scene/furniture.ts の自動配置と、点検の道具・テストが使う）
 *
 * 数えるもの:
 *  - out: 家具の外形が、置いた部屋の壁の面より外へ出ている（壁にめり込む・外壁の外に浮く）
 *  - overlap: 家具どうしが重なる（ソファの上にベッド、食卓がキッチンに食い込む）。自動で置いた家具は、階段の範囲に掛かるのも数える
 *  - door: 戸の前（開き戸の板が回る所・引戸の通り口の前）をふさぐ
 *
 * 外形は家具の平面の外形（scene/furniture.ts の furnitureDims）を向きどおりに回した長方形。
 * ラグ・鏡・植物（天板の上の枝もの）は数えない。
 */
import { pointInPolygon, distPointSegment } from './geometry';
import type { Floor, FurnitureItem, FurnitureKind, Opening, Room, Vec2 } from './types';

/**
 * 平面の外形 (m): 幅 w（並び方向）、奥行 d、基準点から奥行方向への始まり v0。
 * parts があれば、外形はその長方形の集まり（局所座標 u = 並び方向・v = 奥行方向。対面キッチンの壁側の列と、カウンター＋通路）
 */
export type DimsFn = (it: FurnitureItem) => { w: number; d: number; v0: number; parts?: { u0: number; u1: number; v0: number; v1: number }[] };

/** 数えない家具（床に置く物でない・ほかの物の上や下に重ねて置く物） */
export const FIT_SKIP = new Set<FurnitureKind>(['rug', 'mirror', 'plant']);
/** 戸の前に置いても通り道をふさがない物（壁に掛ける・浮かせる・床に敷く） */
const DOOR_SKIP = new Set<FurnitureKind>(['rug', 'mirror', 'plant', 'hanger']);

/** はみ出しの許し（mm）: 壁の芯から、この距離より内側に収まればよい（壁の厚みの半分 50〜80 より少し小さく） */
export const OUT_MARGIN = 40;
/** 重なりの許し（㎡）: 椅子が少しテーブルの下へ入る程度 */
export const OVERLAP_TOL = 0.04;
/** 戸の前に掛かってよい広さ（㎡） */
export const DOOR_TOL = 0.03;

/** ホームエレベーターの区画か（室名「EV」「ELV」「エレベーター」） */
export function isElevatorRoom(r: Pick<Room, 'name'> | null | undefined): boolean {
  if (!r?.name) return false;
  const n = r.name.normalize('NFKC').replace(/\s/g, '');
  return /^(EV|ELV|E\.V\.?)$|エレベータ/i.test(n);
}

/** 家具の外形（mm の四隅）。外形を包む 1 つの長方形 */
export function itemCorners(it: FurnitureItem, dims: DimsFn): Vec2[] {
  const { w, d, v0 } = dims(it);
  return localRect(it, -w / 2, w / 2, v0, v0 + d);
}
/** 家具の外形の部分ごとの長方形（mm の四隅）。parts が無ければ itemCorners と同じ 1 つ */
export function itemParts(it: FurnitureItem, dims: DimsFn): Vec2[][] {
  const dm = dims(it);
  if (!dm.parts?.length) return [itemCorners(it, dims)];
  return dm.parts.map((p) => localRect(it, p.u0, p.u1, p.v0, p.v1));
}
function localRect(it: FurnitureItem, u0: number, u1: number, v0: number, v1: number): Vec2[] {
  const r = (it.rot * Math.PI) / 180;
  const ax = Math.cos(r), ay = Math.sin(r);
  const nx = -Math.sin(r), ny = Math.cos(r);
  return [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ].map(([u, v]) => ({ x: it.x + (ax * u + nx * v) * 1000, y: it.y + (ay * u + ny * v) * 1000 }));
}
/** 部分の集まりどうしの重なり（mm²） */
function partsOverlap(a: Vec2[][], b: Vec2[][]): number {
  let s = 0;
  for (const p of a) for (const q of b) s += overlapArea(p, q);
  return s;
}

function signedArea(p: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 凸多角形どうしの重なり（Sutherland–Hodgman） */
function clip(subject: Vec2[], clipper: Vec2[]): Vec2[] {
  let out = subject;
  const s0 = signedArea(clipper) >= 0 ? 1 : -1;
  for (let i = 0; i < clipper.length && out.length; i++) {
    const a = clipper[i], b = clipper[(i + 1) % clipper.length];
    const side = (p: Vec2) => s0 * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    const inp = out;
    out = [];
    for (let j = 0; j < inp.length; j++) {
      const p = inp[j], q = inp[(j + 1) % inp.length];
      const sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  return out;
}

/** 2 つの凸多角形の重なりの面積（mm²） */
export function overlapArea(a: Vec2[], b: Vec2[]): number {
  const c = clip(a, b);
  return c.length >= 3 ? Math.abs(signedArea(c)) : 0;
}

/**
 * 外形が部屋の壁の面より外へ出ている深さ（mm）。辺の上を 50mm おきにたどり、
 * 多角形（壁の芯）の外の点は「芯までの距離 + margin」、内側でも芯まで margin 未満の点は「margin − 距離」を、はみ出しとみなす
 */
export function depthOutside(corners: Vec2[], poly: Vec2[], margin = OUT_MARGIN): number {
  if (poly.length < 3) return 0;
  let worst = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(L / 50));
    for (let k = 0; k < n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      let d = Infinity;
      for (let j = 0; j < poly.length; j++) d = Math.min(d, distPointSegment(p, poly[j], poly[(j + 1) % poly.length]));
      const over = pointInPolygon(p, poly) ? margin - d : margin + d;
      worst = Math.max(worst, over);
    }
  }
  return worst;
}

/**
 * 戸の前の、家具を置いてはいけない所（mm の凸の四角形）:
 *  - 開き戸: 板が回る側に、戸の幅 × 戸の幅（板の円弧を囲む四角。両開きは半分）、反対側は通り口の前 450
 *  - 引戸・開口: 両側とも通り口の前 350（人が入ってすぐ向きを変える所）
 */
export function doorZones(f: Floor, o: Opening): Vec2[][] {
  if (o.kind !== 'door' && o.kind !== 'sliding' && o.kind !== 'open') return [];
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return [];
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 1) return [];
  const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L;
  const nx = -uy, ny = ux;
  const half = (w.thickness || 120) / 2;
  const p0 = { x: w.a.x + ux * o.t0, y: w.a.y + uy * o.t0 };
  const p1 = { x: w.a.x + ux * o.t1, y: w.a.y + uy * o.t1 };
  const width = Math.abs(o.t1 - o.t0);
  const quad = (sg: number, depth: number): Vec2[] => [
    { x: p0.x + nx * sg * half, y: p0.y + ny * sg * half },
    { x: p1.x + nx * sg * half, y: p1.y + ny * sg * half },
    { x: p1.x + nx * sg * (half + depth), y: p1.y + ny * sg * (half + depth) },
    { x: p0.x + nx * sg * (half + depth), y: p0.y + ny * sg * (half + depth) },
  ];
  const APPROACH = 450;
  if (o.kind === 'door') {
    const sw = o.swingSide ?? 1;
    if (o.leaf === 'fold') return [quad(sw, Math.max(APPROACH, Math.min(width / 2, 450))), quad(-sw, APPROACH)];
    // 板が回る扇形（吊元を中心に、閉じた向きから壁に直角まで）。両開きは両端から半分ずつ
    const sector = (h: Vec2, toward: Vec2, r: number): Vec2[] => {
      const c = { x: h.x + nx * sw * half, y: h.y + ny * sw * half };
      const pts: Vec2[] = [c];
      for (let k = 0; k <= 6; k++) {
        const a = (Math.PI / 2) * (k / 6);
        const dx = toward.x * Math.cos(a) + nx * sw * Math.sin(a);
        const dy = toward.y * Math.cos(a) + ny * sw * Math.sin(a);
        pts.push({ x: c.x + dx * r, y: c.y + dy * r });
      }
      return pts;
    };
    const fwd = { x: ux, y: uy }, back = { x: -ux, y: -uy };
    const leaves =
      o.leaf === 'double'
        ? [sector(p0, fwd, width / 2), sector(p1, back, width / 2)]
        : [o.hingeAtStart === false ? sector(p1, back, Math.min(width, 1000)) : sector(p0, fwd, Math.min(width, 1000))];
    return [...leaves, quad(sw, APPROACH), quad(-sw, APPROACH)];
  }
  // 引戸・開口は板が回らないので、通り口の前 350（入ってすぐ向きを変えられる幅）
  return [quad(1, 350), quad(-1, 350)];
}

const stairRect = (st: { minX: number; minY: number; maxX: number; maxY: number }): Vec2[] => [
  { x: st.minX, y: st.minY },
  { x: st.maxX, y: st.minY },
  { x: st.maxX, y: st.maxY },
  { x: st.minX, y: st.maxY },
];

/** 家具 1 つの崩れ（置く前の確かめ）。others = 同じ階にすでに置いた家具 */
export function itemFaults(
  it: FurnitureItem,
  f: Floor,
  others: FurnitureItem[],
  dims: DimsFn,
  o: { room?: Room | null; doors?: boolean; stairs?: boolean } = {},
): { out: number; overlap: number; door: number; overlapWith?: string; doorId?: string } {
  const res: { out: number; overlap: number; door: number; overlapWith?: string; doorId?: string } = { out: 0, overlap: 0, door: 0 };
  if (FIT_SKIP.has(it.kind)) return res;
  const c = itemParts(it, dims);
  const room = o.room ?? f.rooms.find((r) => r.id === it.roomId);
  if (room) res.out = Math.max(0, ...c.map((p) => depthOutside(p, room.polygon)));
  for (const x of others) {
    if (x === it || x.id === it.id || FIT_SKIP.has(x.kind)) continue;
    const a = partsOverlap(c, itemParts(x, dims)) / 1e6;
    if (a > res.overlap) {
      res.overlap = a;
      res.overlapWith = x.id;
    }
  }
  // 階段の範囲（自動で置く家具だけ。図面の階段下の収納・トイレは図面どおり）
  if (o.stairs)
    for (const st of f.stairs ?? []) {
      const a = partsOverlap(c, [stairRect(st)]) / 1e6;
      if (a > res.overlap) {
        res.overlap = a;
        res.overlapWith = `stairs:${st.id}`;
      }
    }
  if (o.doors !== false && !DOOR_SKIP.has(it.kind))
    for (const op of f.openings)
      for (const z of doorZones(f, op)) {
        const a = partsOverlap(c, [z]) / 1e6;
        if (a > res.door) {
          res.door = a;
          res.doorId = op.id;
        }
      }
  return res;
}

/** 崩れが許しの中か */
export const faultsOk = (r: { out: number; overlap: number; door: number }, o: { doors?: boolean } = {}) =>
  r.out <= 0 && r.overlap <= OVERLAP_TOL && (o.doors === false || r.door <= DOOR_TOL);

export interface FurnitureFault {
  kind: 'out' | 'overlap' | 'door';
  level: number;
  itemId: string;
  itemKind: FurnitureKind;
  roomId?: string;
  /** 自動で置いた家具か（id が fi で始まる） */
  auto: boolean;
  /** out: はみ出し mm、overlap・door: 重なり ㎡ */
  amount: number;
  /** 相手（overlap: 家具の id、door: 戸の id） */
  other?: string;
}

/** 置いた家具（階ごと）の崩れを数える */
export function furnitureFaults(floors: Floor[], items: Map<number, FurnitureItem[]>, dims: DimsFn): FurnitureFault[] {
  const out: FurnitureFault[] = [];
  for (const f of floors) {
    const its = (items.get(f.level) ?? []).filter((it) => !FIT_SKIP.has(it.kind));
    const auto = (it: FurnitureItem) => it.id.startsWith('fi');
    for (let i = 0; i < its.length; i++) {
      const it = its[i];
      // 重なりは、後に置いた方で 1 回だけ数える
      const r = itemFaults(it, f, its.slice(0, i), dims, { stairs: auto(it) });
      const base = { level: f.level, itemId: it.id, itemKind: it.kind, roomId: it.roomId, auto: auto(it) };
      if (r.out > 0) out.push({ ...base, kind: 'out', amount: Math.round(r.out) });
      if (r.overlap > OVERLAP_TOL) out.push({ ...base, kind: 'overlap', amount: +r.overlap.toFixed(2), other: r.overlapWith });
      if (r.door > DOOR_TOL) out.push({ ...base, kind: 'door', amount: +r.door.toFixed(2), other: r.doorId });
    }
  }
  return out;
}
