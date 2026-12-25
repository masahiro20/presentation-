/**
 * 建物 1 棟の見た目の割り付け（three に依らない純粋な関数）: 屋根の掛け方・外壁の色と仕上げ・窓・玄関・バルコニー・樋。
 * 足元の輪郭・高さは実測（PLATEAU・国土地理院）。屋根の色と形は航空写真から。残りは推測（日本の住宅の決まりから、建物の鍵を種に割り付ける）
 */
import { area2, boundRect, clamp, coverRects, hashSeed, inRing, rectPoint, rng, tidyRing, toRect } from './geom';
import { kindOf, type HouseClass, type Kind } from './kind';
import { readRoofKind, readSolar, type RoofRead } from './photoRead';
import type { EN, Photo, Provenance, Rect, TownBuilding, TownRoofKind } from './types';

/** 向きのある直方体。c = 底面の中心、u = lx の向き（水平）、ly = 高さ、lz = 奥行（u を左へ 90 度回した向き） */
export interface Box {
  c: EN;
  y: number;
  u: EN;
  lx: number;
  ly: number;
  lz: number;
  color: string;
  prov: Provenance;
  /** 何の部品か（点検・テスト用） */
  part: string;
}

/** ガラスの面（壁に平行。c = 下端の中心、u = 横の向き、外向きの法線は u の右側） */
export interface Pane {
  c: EN;
  y: number;
  u: EN;
  w: number;
  h: number;
  /** 0 = 暗い室内、1 = 白いレースのカーテン */
  tone: number;
}

export interface RoofPiece {
  rect: Rect;
  kind: TownRoofKind;
  ridgeLong: boolean;
  /** ワールド y */
  eaveY: number;
  ridgeY: number;
  /** 片流れの高い側（長手の辺の +t 側か −t 側か） */
  highPlus: boolean;
  /** 軒の出・けらばの出 (m) */
  over: number;
}

/** 0 = 塗り壁 1 = 横張りサイディング 2 = 石積み調・タイル調のパネル 3 = 縦の金属板 4 = ALC・コンクリートの大きな目地 */
export type WallStyle = 0 | 1 | 2 | 3 | 4;
/** 0 = 瓦 1 = スレート 2 = 金属の縦葺き 3 = 陸屋根の防水 */
export type RoofStyle = 0 | 1 | 2 | 3;

export type { HouseClass };

/** 1 階の下屋・玄関の庇（壁から下がる短い屋根。推測） */
export interface Pent {
  /** 壁の線の始点・向き・長さ（外は右側） */
  a: EN;
  u: EN;
  L: number;
  /** 壁に付く高さ（ワールド y）・出・下がり */
  y: number;
  out: number;
  drop: number;
}
/** 太陽光パネル（主な屋根の、長方形の座標での範囲。写真から） */
export interface Solar {
  s0: number;
  s1: number;
  t0: number;
  t1: number;
}

export interface HouseLook {
  id: string;
  /** 描かない（場所だけ） */
  skip?: boolean;
  cls: HouseClass;
  ring: EN[];
  bottomY: number;
  baseY: number;
  /** 壁の上端（ワールド y） */
  wallTopY: number;
  floors: number;
  floorH: number;
  wall: string;
  /** 2 色使いの 1 階の色 */
  wallLow: string | null;
  wallStyle: WallStyle;
  roofColor: string;
  roofStyle: RoofStyle;
  roofs: RoofPiece[];
  pents: Pent[];
  solar: Solar | null;
  /** 1 階が店 */
  storefront: boolean;
  /** 壁の無い屋根の高さの厚み・柱だけの建物 */
  open: boolean;
  /** 形が実データの屋根・壁 */
  solid: TownBuilding['solid'] | null;
  /** 陸屋根のパラペットの高さ（wallTopY の上に立ち上がる分は含めない） */
  parapet: number;
  boxes: Box[];
  panes: Pane[];
  /** 玄関のある辺（道路側）と玄関の位置 */
  door: { p: EN; out: EN } | null;
  seed: number;
  prov: { outline: Provenance; height: Provenance; roofKind: Provenance; roofColor: Provenance; wall: Provenance; openings: Provenance; solar?: Provenance };
}

/** 外壁の色（低い彩度。日本の住宅地に多い順に重み）。新しめの家: 白・灰・グレージュが主で、濃い色が少し */
const HOUSE_WALLS: [string, number][] = [
  ['#eceae4', 20], ['#e2e1dc', 15], ['#d6d5d0', 11], ['#d8d4cc', 10], ['#c9c5bc', 9], ['#e2ddd3', 7], ['#b4b1aa', 7], ['#9c9b98', 5], ['#bcb5aa', 5], ['#87817b', 3], ['#64656a', 4], ['#4b4d52', 4], ['#59636b', 2], ['#787069', 2],
];
/** 年数のたった家: 塗り壁・モルタル（生成り・白茶・薄い灰・うぐいす） */
const OLD_WALLS: [string, number][] = [['#dddad2', 18], ['#d0cbc1', 14], ['#e4e1d8', 16], ['#c8c4ba', 13], ['#beb7ab', 8], ['#cfd0cb', 11], ['#b9b8ae', 7], ['#a39b8f', 4]];
const BLOCK_WALLS: [string, number][] = [['#dcdbd6', 20], ['#cdcbc5', 14], ['#e6e4de', 14], ['#b8b8b5', 11], ['#c6bfb5', 6], ['#a19a90', 5], ['#9ba1a5', 6], ['#847a74', 4], ['#a29a93', 4], ['#74777b', 4]];
const METAL_WALLS: [string, number][] = [['#d4d6d5', 14], ['#c2c7c9', 12], ['#dddbd2', 12], ['#a9b1b5', 7], ['#b9c0b6', 4], ['#8f969b', 5], ['#c3bdb2', 5]];
const SCHOOL_WALLS: [string, number][] = [['#e6e2d6', 10], ['#dedcd5', 8], ['#ebe8e0', 8], ['#d5cfc5', 3]];
/** 2 色使いの 1 階（または 2 階）の濃い方 */
const ACCENTS = ['#7a756f', '#6b6a68', '#8f8b84', '#69635e', '#515358', '#9c978f', '#5e6469'];
const SASH = { old: '#8d8a84', bronze: '#5b5148', white: '#e8e8e4', black: '#33343a' };

function pick<T>(list: [T, number][], r: number): T {
  const sum = list.reduce((a, b) => a + b[1], 0);
  let t = r * sum;
  for (const [v, w] of list) if ((t -= w) <= 0) return v;
  return list[list.length - 1][0];
}

export function hexRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export function shade(hex: string, k: number): string {
  return `#${hexRgb(hex).map((v) => Math.round(clamp(v * k, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

/** 屋根の色から、葺き方を見立てる */
export function roofStyleOf(color: string, kind: TownRoofKind, r: number): RoofStyle {
  if (kind === 'flat') return 3;
  const [R, G, B] = hexRgb(color);
  const max = Math.max(R, G, B);
  const sat = max ? (max - Math.min(R, G, B)) / max : 0;
  // 色みのある屋根（赤茶・青・いぶし）と寄棟は瓦が多い。片流れは金属
  if (kind === 'shed') return r < 0.7 ? 2 : 1;
  if (sat > 0.28) return r < 0.75 ? 0 : 1;
  return r < 0.42 ? 0 : r < 0.85 ? 1 : 2;
}

interface PlanOpts {
  photo: Photo | null;
  /** 写真から拾った屋根の色 */
  roofColor: string | null;
  /** 道路のある方（輪郭の辺の中点 → 道の端までの距離。小さいほど近い） */
  roadNear: (p: EN) => number;
  /** 外へ向けて、隣の建物までの空き (m)（無ければ Infinity） */
  clearance: (p: EN, out: EN) => number;
  light?: boolean;
  /** 地面の高さ（坂で、窓が地面に埋まらないように） */
  groundY?: (e: number, n: number) => number;
  /** 種類の見立て */
  kind?: Kind;
  /** 遠くの建物: 窓を簡単にする */
  plain?: boolean;
}

/** 屋根の掛け方を決める */
function planRoofs(b: TownBuilding, ring: EN[], cls: HouseClass, photo: Photo | null, rnd: () => number): { pieces: RoofPiece[]; eave: number; ridge: number; kind: TownRoofKind; prov: Provenance } {
  const flat = { pieces: [], eave: b.height, ridge: b.height, kind: 'flat' as TownRoofKind, prov: 'measured' as Provenance };
  if (b.solid || b.far) return flat;
  if (b.roofLocked === 'flat') return { ...flat, prov: 'assumed' };
  const area = Math.abs(area2(ring)) / 2;
  const rects = coverRects(ring);
  if (!rects) return flat;
  const main = [...rects].sort((p, q) => q.long * q.short - p.long * p.short)[0];
  const read: RoofRead | null = photo ? readRoofKind(photo, main) : null;
  const known = b.eave != null && b.ridge != null && b.ridge - b.eave > 0.3;
  if (!known && !b.roofLocked) {
    // 影の計算では箱: 住宅の大きさで、写真に屋根の面の明るさの差が見えるか、写真が無いときだけ屋根を掛ける
    if (!(cls === 'house' || cls === 'shed' || (cls === 'works' && area < 1500) || (cls === 'apartment' && b.height < 9)) || (cls === 'house' && area > 340) || main.short > (cls === 'works' ? 34 : 15)) return flat;
    if (cls !== 'works' && (area < 24 || b.height < 3.4)) return flat;
    if (read && read.kind === 'flat' && read.confidence > 0.45) return flat;
  }
  let kind: TownRoofKind = b.roofLocked ?? (read && read.kind !== 'flat' ? read.kind : cls === 'works' || cls === 'apartment' ? 'gable' : b.height < 4.2 || rnd() < 0.45 ? 'hip' : 'gable');
  // 工場・倉庫: ゆるい切妻の折板
  if (cls === 'works' && !b.roofLocked && kind === 'hip') kind = 'gable';
  let ridgeLong = read && read.kind === 'gable' ? read.ridgeLong : true;
  if (b.roofLocked) ridgeLong = true;
  const prov: Provenance = b.roofLocked ? 'measured' : read && read.kind !== 'flat' ? 'photo' : 'assumed';
  // 4 寸勾配。棟は影の計算の形の最高点に合わせる（影の先端と屋根の棟が食い違わないように）
  const run = main.short / 2;
  let rise = known ? b.ridge! - b.eave! : clamp(run * (cls === 'works' ? 0.16 : 0.42), 0.5, 2.4);
  rise = clamp(rise, 0.5, kind === 'shed' ? main.short * 0.45 : run * 0.75);
  const ridge = known ? b.ridge! : b.height + rise * 0.45;
  const eave = Math.max(2.2, ridge - rise);
  const slope = (ridge - eave) / Math.max(0.5, run);
  const over = 0.42 + rnd() * 0.2;
  const highPlus = rnd() < 0.5;
  const pieces = rects.map((r) => {
    // 同じ勾配で掛ける: 短い棟は低く納まる
    const span = kind === 'gable' && !ridgeLong ? r.long / 2 : r.short / 2;
    const top = kind === 'shed' ? ridge : Math.min(ridge, eave + slope * span);
    return { rect: r, kind, ridgeLong: r === main ? ridgeLong : true, eaveY: b.baseY + eave, ridgeY: b.baseY + top, highPlus, over };
  });
  if (kind === 'shed' && rects.length > 1) {
    kind = 'hip';
    for (const p of pieces) p.kind = 'hip';
  }
  return { pieces, eave, ridge, kind, prov };
}

export function planHouse(b: TownBuilding, o: PlanOpts): HouseLook {
  const seed = hashSeed(b.id);
  const rnd = rng(seed);
  const ring = tidyRing(b.ring);
  const kind = o.kind ?? kindOf(b);
  const cls = kind.cls;
  const R = planRoofs(b, ring, cls, o.photo, rng(seed ^ 0x51));
  const eave = R.eave;
  // 坂: 床の高さを、足元の低い側から地面の中ほどまで上げる（低い側は基礎・擁壁になる）。屋根の高さは影の計算の形のまま
  let lift = 0;
  if (o.groundY && !b.far && !(globalThis as { __NO_townLift?: boolean }).__NO_townLift) {
    const g = ring.flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return [o.groundY!(p.e, p.n), o.groundY!((p.e + q.e) / 2, (p.n + q.n) / 2)];
    }).filter(Number.isFinite).sort((p, q) => p - q);
    if (g.length && g[g.length - 1] - b.baseY > 0.5) lift = clamp(g[Math.floor(g.length * 0.6)] - b.baseY, 0, Math.max(0, eave - (eave > 5.4 ? 5.1 : 2.6)));
  }
  const tall = eave - lift;
  const res = cls === 'house' || cls === 'shed';
  const per = res ? 2.8 : cls === 'apartment' ? 2.95 : cls === 'works' ? 5 : 3.5;
  const floors = cls === 'shed' || cls === 'canopy' ? 1 : clamp(Math.round(b.storeys && tall / b.storeys > 2.2 && tall / b.storeys < 4.4 ? b.storeys : (tall - (res ? 0.3 : 0.2)) / per), 1, 60);
  const floorH = Math.min(res ? 3.1 : cls === 'works' ? 7 : 4.4, tall / floors);
  const roofColor = b.roofColor ?? o.roofColor ?? ['#5f6165', '#77787a', '#6b625a', '#54585f'][Math.floor(rnd() * 4)];
  const style: RoofStyle = b.solid ? (R.kind === 'flat' && !res ? 3 : roofStyleOf(roofColor, 'hip', rnd())) : cls === 'works' || cls === 'canopy' || (cls === 'shed' && rnd() < 0.7) ? 2 : roofStyleOf(roofColor, R.kind, rnd());
  const old = style === 0 ? rnd() < 0.75 : rnd() < 0.3;
  const walls = cls === 'works' || cls === 'shed' ? METAL_WALLS : cls === 'school' ? SCHOOL_WALLS : cls === 'house' ? (old ? OLD_WALLS : HOUSE_WALLS) : BLOCK_WALLS;
  const wall = b.wallColor ?? pick(walls, rnd());
  const q = rnd();
  const wallStyle: WallStyle =
    cls === 'works' || cls === 'shed' ? 3 : cls === 'school' ? 0 : cls === 'office' ? (q < 0.45 ? 4 : q < 0.8 ? 2 : 0) : cls === 'shop' ? (q < 0.4 ? 3 : q < 0.7 ? 0 : 4) : cls === 'apartment' ? (q < 0.45 ? 2 : q < 0.75 ? 0 : 4) : old ? (q < 0.72 ? 0 : 1) : pick<WallStyle>([[1, 38], [0, 34], [2, 12], [3, 14]], q);
  const wallLow = cls === 'house' && !old && floors >= 2 && !b.wallColor && rnd() < 0.36 ? ACCENTS[Math.floor(rnd() * ACCENTS.length)] : null;
  const look: HouseLook = {
    id: b.id,
    skip: b.skip,
    cls,
    ring,
    bottomY: b.bottomY,
    baseY: b.baseY + lift,
    wallTopY: b.baseY + eave,
    floors,
    floorH,
    wall,
    wallLow,
    wallStyle,
    roofColor,
    roofStyle: style,
    roofs: R.pieces,
    pents: [],
    solar: null,
    storefront: !!kind.storefront,
    open: cls === 'canopy',
    solid: b.solid ?? null,
    parapet: R.kind === 'flat' ? (cls === 'canopy' ? 0 : res ? 0.25 : tall > 9 ? 0.9 : 0.45) : 0,
    boxes: [],
    panes: [],
    door: null,
    seed,
    prov: { outline: 'measured', height: 'measured', roofKind: b.solid ? 'measured' : R.prov, roofColor: b.roofColor || o.roofColor ? 'photo' : 'assumed', wall: b.wallColor ? 'photo' : 'assumed', openings: 'assumed' },
  };
  if (b.far || b.skip || ring.length < 3) return look;
  if (o.photo && !b.solid && look.roofs.length && (cls === 'house' || cls === 'apartment')) {
    const main = look.roofs.reduce((p, q2) => (q2.rect.long * q2.rect.short > p.rect.long * p.rect.short ? q2 : p));
    if (main.kind !== 'shed' && main.ridgeLong) look.solar = readSolar(o.photo, main.rect, main.kind === 'hip');
    if (look.solar) {
      // 交わる屋根に食い込む所には置かない
      const sl = look.solar;
      const top = (p: EN, q2: RoofPiece) => {
        const v = toRect(q2.rect, p);
        const [a, b] = q2.ridgeLong ? [v.t, q2.rect.short / 2] : [v.s, q2.rect.long / 2];
        return Math.abs(v.s) > q2.rect.long / 2 || Math.abs(v.t) > q2.rect.short / 2 ? -Infinity : q2.ridgeY - ((q2.ridgeY - q2.eaveY) * Math.abs(a)) / b;
      };
      for (let i = 0; i < 25 && look.solar; i++) {
        const p = rectPoint(main.rect, sl.s0 + ((sl.s1 - sl.s0) * (i % 5)) / 4, sl.t0 + ((sl.t1 - sl.t0) * Math.floor(i / 5)) / 4);
        if (look.roofs.some((q2) => q2 !== main && top(p, q2) > top(p, main) - 0.05)) look.solar = null;
      }
    }
    if (look.solar) look.prov.solar = 'photo';
  }
  layoutFacade(look, o, old, rnd);
  return look;
}

/** 窓の型: 幅・高さ・床からの高さ */
const WIN = {
  big: { w: 1.65, h: 2.0, sill: 0.12 },
  mid: { w: 1.65, h: 1.15, sill: 0.95 },
  half: { w: 1.2, h: 1.1, sill: 1.0 },
  small: { w: 0.62, h: 0.85, sill: 1.2 },
  slit: { w: 0.4, h: 1.25, sill: 0.95 },
} as const;
type WinKind = keyof typeof WIN;

function layoutFacade(k: HouseLook, o: PlanOpts, old: boolean, rnd: () => number) {
  const { ring, floors, floorH, baseY } = k;
  const sash = old ? (rnd() < 0.6 ? SASH.old : SASH.bronze) : rnd() < 0.45 ? SASH.white : rnd() < 0.5 ? SASH.black : SASH.bronze;
  const trim = old ? shade(k.wall, 0.72) : rnd() < 0.5 ? '#ece9e2' : shade(k.wall, 0.8);
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b.e - a.e, b.n - a.n);
    const u = { e: (b.e - a.e) / (L || 1), n: (b.n - a.n) / (L || 1) };
    // 反時計回りなので外は右側
    const out = { e: u.n, n: -u.e };
    const m = { e: (a.e + b.e) / 2, n: (a.n + b.n) / 2 };
    const probe = [0.25, 0.5, 0.75].map((t) => o.clearance({ e: a.e + (b.e - a.e) * t + out.e * 0.05, n: a.n + (b.n - a.n) * t + out.n * 0.05 }, out));
    return { a, L, u, out, m, clear: Math.min(...probe), road: o.roadNear({ e: m.e + out.e * 0.5, n: m.n + out.n * 0.5 }), south: -out.n };
  });
  type Edge = (typeof edges)[number];
  const at = (ed: Edge, s: number, off = 0): EN => ({ e: ed.a.e + ed.u.e * s + ed.out.e * off, n: ed.a.n + ed.u.n * s + ed.out.n * off });
  const box = (ed: Edge, s: number, off: number, y: number, lx: number, ly: number, lz: number, color: string, part: string) => k.boxes.push({ c: at(ed, s, off + lz / 2), y, u: ed.u, lx, ly, lz, color, prov: 'assumed', part });
  /** 壁の外の地面の高さ（坂の高い側では、床より上に来る） */
  const ground = (ed: Edge, s: number) => {
    if (!o.groundY) return -Infinity;
    const p = at(ed, s, 0.3);
    return o.groundY(p.e, p.n);
  };
  /** 窓 1 つ: 枠（壁から 5 cm 出る）とガラス 2 枚（引き違い）。上に小庇やシャッターの箱。地面に埋まる窓は付けない */
  const windowAt = (ed: Edge, s: number, y: number, w: number, h: number, opt: { shutter?: boolean; hood?: boolean; split?: boolean } = {}) => {
    if (ground(ed, s) > y + 0.03) return false;
    if (o.plain) {
      const tone = rnd() < 0.3 ? 0.35 : 0.04;
      k.panes.push({ c: at(ed, s, 0.02), y, u: ed.u, w, h, tone });
      return true;
    }
    box(ed, s, 0, y - 0.05, w + 0.1, h + 0.1, 0.05, sash, 'window');
    const tone = rnd() < 0.36 ? 0.3 + rnd() * 0.3 : rnd() * 0.1;
    const split = opt.split ?? w > 1;
    // 引き違いの召し合わせを見せるため、2 枚の間を少し空ける
    const n = split ? 2 : 1;
    for (let i = 0; i < n; i++) k.panes.push({ c: at(ed, s + (i - (n - 1) / 2) * (w / n), 0.058), y, u: ed.u, w: w / n - 0.045, h: h - 0.03, tone: clamp(tone + (rnd() - 0.5) * 0.1, 0, 1) });
    if (opt.shutter) box(ed, s, 0, y + h + 0.03, w + 0.22, 0.26, 0.2, sash === SASH.black ? '#55565a' : '#d6d3ca', 'shutter');
    else if (opt.hood) box(ed, s, 0, y + h + 0.12, w + 0.3, 0.05, 0.4, trim, 'hood');
    return true;
  };
  if (k.cls === 'canopy') {
    // 壁の無い屋根（自転車置き場・車庫）: 柱と梁
    for (const ed of edges) {
      if (ed.L < 1) continue;
      const n = Math.max(1, Math.round(ed.L / 3.2));
      for (let i = 0; i < n; i++) {
        const y0 = Math.max(k.bottomY, Number.isFinite(ground(ed, 0)) ? ground(ed, (ed.L * i) / n) - 0.1 : k.bottomY);
        box(ed, clamp((ed.L * i) / n, 0.08, ed.L - 0.08), -0.16, y0, 0.1, k.wallTopY - y0 - 0.12, 0.1, '#b9bbb9', 'post');
      }
    }
    return;
  }
  if (k.cls === 'shed') {
    // 物置・農小屋: 引き戸 1 つと、小さな窓
    const front = edges.filter((e) => e.L > 1.6 && e.clear > 0.7).sort((p, q) => q.road - p.road)[0];
    if (!front) return;
    const w = Math.min(front.L - 0.5, k.floorH > 2.9 ? 2.7 : 1.7);
    const y = Math.max(baseY, Math.min(ground(front, front.L / 2), k.wallTopY - 2.3));
    const h = Math.min(k.floorH > 2.9 ? 2.6 : 1.95, k.wallTopY - y - 0.35);
    if (h > 1.4) box(front, front.L / 2, 0, y + 0.06, w, h, 0.05, rnd() < 0.5 ? '#9aa09f' : '#7d8385', 'door');
    for (const ed of edges) if (ed !== front && ed.L > 2.4 && ed.clear > 0.8 && rnd() < 0.5) windowAt(ed, ed.L / 2, baseY + 1.3, 0.8, 0.6);
    return;
  }

  if (k.cls === 'house') {
    // 玄関: 道路に一番近い辺（1.6 m 以上）
    const front = edges.filter((e) => e.L > 1.7 && e.clear > 1).sort((p, q) => q.road - p.road)[0] ?? null;
    let doorS = -1;
    if (front) {
      doorS = front.L < 3.2 ? front.L / 2 : (rnd() < 0.5 ? 1 : -1) > 0 ? 1.15 + rnd() * 0.5 : front.L - 1.15 - rnd() * 0.5;
      // 坂の高い側に玄関があるときは、地面の高さに合わせる
      const gd = ground(front, doorS);
      const dy = Number.isFinite(gd) ? clamp(gd - baseY, 0, Math.max(0, k.wallTopY - baseY - 2.7)) : 0;
      const doorY = baseY + dy;
      const dc = old ? '#554b43' : ['#463e38', '#3c3d40', '#6d6157', '#2f3336'][Math.floor(rnd() * 4)];
      box(front, doorS, 0, doorY, 1.7, 0.16, 1.1, '#a9a69f', 'porch');
      box(front, doorS, 0, doorY + 0.16, 1.02, 2.22, 0.06, sash, 'door');
      box(front, doorS, 0.06, doorY + 0.18, 0.9, 2.16, 0.02, dc, 'door');
      if (k.wallTopY - doorY > 2.75) box(front, doorS, 0, doorY + 2.52, 1.9, 0.13, 1.0, trim, 'canopy');
      if (rnd() < 0.6) windowAt(front, clamp(doorS + (doorS > front.L / 2 ? -0.95 : 0.95), 0.5, front.L - 0.5), doorY + 0.75, 0.32, 1.45, { split: false });
      k.door = { p: at(front, doorS), out: front.out };
      // 店を兼ねた家: 1 階の道側をガラスの引き戸と日よけに
      if (k.storefront && front.L > 4.2) {
        const s0 = doorS > front.L / 2 ? 0.4 : doorS + 0.9;
        const s1 = doorS > front.L / 2 ? doorS - 0.9 : front.L - 0.4;
        if (s1 - s0 > 1.8) {
          windowAt(front, (s0 + s1) / 2, doorY + 0.2, s1 - s0, 2.1);
          box(front, (s0 + s1) / 2, 0, doorY + 2.5, s1 - s0 + 0.3, 0.09, 1.1, ['#6d7a6b', '#7a5a4c', '#5c6672', '#a39a8b'][Math.floor(rnd() * 4)], 'canopy');
        }
      }
    }
    // バルコニー: 南を向いた一番長い辺の 2 階
    const sunny = edges.filter((e) => e.south > 0.45 && e.L > 3.4 && e.clear > 1.9).sort((p, q) => q.L * q.south - p.L * p.south)[0] ?? null;
    let bal: { ed: Edge; s0: number; s1: number } | null = null;
    if (sunny && floors >= 2 && rnd() < 0.8) {
      const w = clamp(sunny.L * (0.45 + rnd() * 0.3), 2.6, 5.6);
      const s = rnd() < 0.5 ? w / 2 + 0.05 : sunny.L - w / 2 - 0.05;
      const y = baseY + floorH - 0.12;
      const d = Math.min(1.05, sunny.clear - 0.7);
      const open = rnd() < 0.35;
      const col = k.wallLow && rnd() < 0.5 ? k.wallLow : rnd() < 0.6 ? k.wall : trim;
      box(sunny, s, 0, y, w, 0.16, d, shade(k.wall, 0.86), 'balcony');
      if (open) {
        // 縦格子の手すり
        box(sunny, s, d - 0.05, y + 1.18, w, 0.05, 0.05, sash, 'balcony');
        box(sunny, s, d - 0.05, y + 0.22, w, 0.04, 0.04, sash, 'balcony');
        for (let q = 0; q <= Math.round(w / 0.24); q++) box(sunny, s - w / 2 + 0.02 + q * ((w - 0.04) / Math.round(w / 0.24)), d - 0.045, y + 0.22, 0.025, 0.98, 0.025, sash, 'balcony');
      } else {
        box(sunny, s, d - 0.1, y, w, 1.16, 0.1, col, 'balcony');
        box(sunny, s, d - 0.12, y + 1.16, w + 0.04, 0.05, 0.14, sash, 'balcony');
      }
      for (const e of [-1, 1]) box(sunny, s + e * (w / 2 - 0.05), 0, y, 0.1, 1.16, d - 0.1, col, 'balcony');
      bal = { ed: sunny, s0: s - w / 2, s1: s + w / 2 };
    }
    // 窓: 辺ごとに列を割り、上下の階でそろえる
    for (const ed of edges) {
      if (ed.L < 1.7 || ed.clear < 0.45) continue;
      const cols = Math.max(1, Math.floor((ed.L - 0.4) / (2.5 + rnd() * 0.5)));
      const made = new Array<number>(floors).fill(0);
      const pitch = ed.L / cols;
      for (let c = 0; c < cols; c++) {
        const s0 = pitch * (c + 0.5) + (rnd() - 0.5) * Math.max(0, pitch - 2.4) * 0.6;
        const r = rnd();
        const choose = (q: number): WinKind | null =>
          ed.clear < 1.3
            ? q < 0.5 ? 'small' : q < 0.66 ? 'slit' : null
            : ed.south > 0.45
              ? q < 0.62 ? 'big' : q < 0.95 ? 'mid' : null
              : ed === front
                ? q < 0.38 ? 'mid' : q < 0.62 ? 'half' : q < 0.85 ? 'slit' : null
                : q < 0.26 ? 'mid' : q < 0.5 ? 'half' : q < 0.8 ? 'small' : null;
        const base = choose(r);
        for (let f = 0; f < floors; f++) {
          let kind = rnd() < 0.72 ? base : choose(rnd());
          if (!kind) continue;
          const onBal = bal && bal.ed === ed && f === 1 && s0 > bal.s0 + 0.7 && s0 < bal.s1 - 0.7;
          if (f > 0 && kind === 'big' && !onBal) kind = 'mid';
          if (onBal) kind = 'big';
          const W = WIN[kind];
          let w: number = W.w;
          if (w > pitch - 0.35) w = pitch - 0.35;
          if (w < 0.36) continue;
          let s = clamp(s0, w / 2 + 0.3, ed.L - w / 2 - 0.3);
          // 玄関の戸・小窓とぶつからない所へずらす（無理ならやめる）
          if (ed === front && f === 0 && Math.abs(s - doorS) < w / 2 + 1.35) {
            s = doorS + (s >= doorS ? 1 : -1) * (w / 2 + 1.35);
            if (s < w / 2 + 0.25 || s > ed.L - w / 2 - 0.25) continue;
          }
          if (kind === 'slit') {
            made[f]++;
            windowAt(ed, s, baseY + f * floorH + W.sill, w, W.h, { split: false });
            if (pitch > 2.2 && rnd() < 0.6) windowAt(ed, clamp(s + 0.75, 0.4, ed.L - 0.4), baseY + f * floorH + W.sill, w, W.h, { split: false });
            continue;
          }
          const y = baseY + f * floorH + W.sill + (f === 0 ? 0.35 : 0.05);
          const h = Math.min(W.h, baseY + (f + 1) * floorH - 0.2 - y);
          if (h < 0.5) continue;
          made[f]++;
          windowAt(ed, s, y, w, h, { shutter: (kind === 'big' || kind === 'mid') && f === 0 && rnd() < 0.55, hood: old && rnd() < 0.6 && ed.clear > 1.2 });
        }
      }
      // 窓の無い広い面を残さない: 階ごとに 1 つは付ける
      if (ed.L > 2.6)
        made.forEach((n, f) => {
          const need = Math.max(1, Math.floor(ed.L / 3.7));
          if (ed === front && f === 0) return;
          for (let c = n; c < need; c++) {
            const W = ed.clear < 1.3 || rnd() < 0.5 ? WIN.small : WIN.half;
            const y = baseY + f * floorH + W.sill + 0.05;
            const s = clamp(ed.L * ((c + 0.35 + rnd() * 0.3) / need), 0.7, ed.L - 0.7);
            // すでにある窓と重ならない所だけ
            if (y + W.h < k.wallTopY - 0.15 && !k.panes.some((w) => Math.abs(w.y - y) < 1.6 && Math.hypot(w.c.e - at(ed, s).e, w.c.n - at(ed, s).n) < 1.5)) windowAt(ed, s, y, W.w, W.h);
          }
        });
    }
    // 下屋: 古い家は 1 階の屋根が南側に出る。新しい家は玄関の上だけのことが多い（庇で済ませる）
    if (floors >= 2 && old && k.wallTopY - baseY > 4.6) {
      const ed = edges.filter((e) => e.L > 4.5 && e.clear > 2.2 && (e.south > 0.4 || e === front) && bal?.ed !== e).sort((p, q) => q.L - p.L)[0];
      if (ed) {
        const out = Math.min(1.25, ed.clear - 1);
        const y = baseY + floorH + 0.42;
        k.pents.push({ a: at(ed, 0.1), u: ed.u, L: ed.L - 0.2, y, out, drop: out * 0.42 });
        // 下屋に当たる 2 階の窓は外す
        const hit = (p: EN) => Math.abs((p.e - ed.a.e) * ed.out.e + (p.n - ed.a.n) * ed.out.n) < 0.6 && (p.e - ed.a.e) * ed.u.e + (p.n - ed.a.n) * ed.u.n > -0.2 && (p.e - ed.a.e) * ed.u.e + (p.n - ed.a.n) * ed.u.n < ed.L + 0.2;
        const lo = y - out * 0.42 - 0.1;
        k.panes = k.panes.filter((w) => !(hit(w.c) && w.y < y + 0.05 && w.y + w.h > lo));
        k.boxes = k.boxes.filter((w) => !(hit(w.c) && w.y < y + 0.05 && w.y + w.ly > lo && w.part !== 'downpipe'));
      }
    }
    // 竪樋: 長い辺の角に 2 本。1・2 階の境の幕板
    const corners = edges.filter((e) => e.L > 3 && e.clear > 0.35).slice(0, 2);
    for (const ed of corners) box(ed, 0.12, 0, baseY + 0.05, 0.065, k.wallTopY - baseY - 0.1, 0.075, sash === SASH.black ? '#4a4a4c' : old ? '#8b7a68' : '#e4e2dc', 'downpipe');
    if (floors >= 2 && (k.wallLow || rnd() < 0.35)) for (const ed of edges) if (ed.L > 0.6) box(ed, ed.L / 2, 0, baseY + floorH - 0.08, ed.L + 0.04, 0.16, 0.03, trim, 'band');
    // 室外機: 道路側でない辺の足元
    const back = edges.filter((e) => e !== front && e.L > 2.4 && e.clear > 0.9);
    for (let i = 0; i < Math.min(back.length, 2); i++) {
      if (rnd() < 0.35) continue;
      const ed = back[(i + Math.floor(rnd() * back.length)) % back.length];
      const s = 0.8 + rnd() * (ed.L - 1.6);
      box(ed, s, 0.12, baseY + 0.02, 0.8, 0.62, 0.3, '#dedcd5', 'aircon');
      box(ed, s - 0.12, 0.42, baseY + 0.1, 0.46, 0.46, 0.012, '#8d8f90', 'aircon');
    }
    return;
  }

  layoutBig(k, o, rnd, edges, box, windowAt, ground);
}

interface Side {
  a: EN;
  m: EN;
  L: number;
  u: EN;
  out: EN;
  clear: number;
  road: number;
  south: number;
}

/** 共同住宅・事務所・店・工場・学校: 階ごとに同じ窓が並ぶ。種類で、窓の取り方・1 階・付く物が違う（推測） */
function layoutBig(
  k: HouseLook,
  o: PlanOpts,
  rnd: () => number,
  edges: Side[],
  box: (ed: Side, s: number, off: number, y: number, lx: number, ly: number, lz: number, color: string, part: string) => void,
  windowAt: (ed: Side, s: number, y: number, w: number, h: number, opt?: { shutter?: boolean; hood?: boolean; split?: boolean }) => boolean,
  ground: (ed: Side, s: number) => number,
) {
  const { floors, floorH, baseY, cls } = k;
  const front = edges.filter((e) => e.L > 3 && e.clear > 1.5).sort((p, q) => q.road - p.road)[0] ?? null;
  const open = edges.filter((e) => e.L > 5 && e.clear > 2.2);
  /** 1 階の道側: ガラスの店構え・シャッター・小庇。看板の文字は作らない */
  const shopfront = (ed: Side) => {
    const h = Math.min(2.5, floorH - 0.75);
    if (h < 1.7) return;
    const n = Math.max(1, Math.round(ed.L / 3.4));
    const p = ed.L / n;
    for (let c = 0; c < n; c++) {
      const s = p * (c + 0.5);
      if (rnd() < 0.24) {
        if (ground(ed, s) < baseY + 0.5) box(ed, s, 0, baseY + 0.08, p - 0.4, h, 0.06, rnd() < 0.5 ? '#b4b7b7' : '#8f9596', 'door');
      } else {
        // 歩道が少し高い所では、足元を合わせて背を縮める
        const y = Math.max(baseY + 0.1, Number.isFinite(ground(ed, s)) ? ground(ed, s) + 0.04 : -Infinity);
        if (baseY + 0.1 + h - y > 1.3) windowAt(ed, s, y, p - 0.4, baseY + 0.1 + h - y, { split: p > 2.6 });
      }
    }
    const band = ['#5a6068', '#8c8378', '#d8d5cd', '#6b7568', '#7b5c50'][Math.floor(rnd() * 5)];
    box(ed, ed.L / 2, 0, baseY + h + 0.22, ed.L - 0.3, 0.42, 0.16, band, 'canopy');
    if (rnd() < 0.5) box(ed, ed.L / 2, 0, baseY + h + 0.12, ed.L - 0.3, 0.07, 1.0, shade(band, 0.9), 'canopy');
  };

  if (cls === 'works') {
    // 工場・倉庫: 道側に大きなシャッター、上の方に横長の窓
    for (const ed of edges) {
      if (ed.L < 4 || ed.clear < 0.8) continue;
      const H = k.wallTopY - baseY;
      if (ed === front) {
        const n = clamp(Math.round(ed.L / 9), 1, 4);
        for (let c = 0; c < n; c++) {
          const s = (ed.L / n) * (c + 0.5);
          if (ground(ed, s) < baseY + 0.6) box(ed, s, 0, baseY + 0.05, Math.min(4.2, ed.L / n - 1), Math.min(3.8, H - 0.9), 0.07, rnd() < 0.5 ? '#a9adad' : '#8b979d', 'door');
        }
      }
      const n = Math.max(1, Math.round(ed.L / 5));
      if (H > 4.6) for (let c = 0; c < n; c++) windowAt(ed, (ed.L / n) * (c + 0.5), k.wallTopY - 1.5, Math.min(2.6, ed.L / n - 1), 0.8);
      else if (ed !== front) for (let c = 0; c < n; c++) if (rnd() < 0.6) windowAt(ed, (ed.L / n) * (c + 0.5), baseY + 1.2, 1.7, 0.9);
    }
    return;
  }
  if (cls === 'shop') {
    for (const ed of edges) {
      if (ed.L < 2.4 || ed.clear < 0.8) continue;
      if (ed === front) shopfront(ed);
      const n = Math.max(1, Math.round(ed.L / 4.2));
      for (let f = ed === front ? 1 : 0; f < floors; f++) for (let c = 0; c < n; c++) if (rnd() < 0.7) windowAt(ed, (ed.L / n) * (c + 0.5), baseY + f * floorH + 1.0, Math.min(1.8, ed.L / n - 0.6), Math.min(1.2, floorH - 1.4));
    }
    return rooftop(k, rnd);
  }
  if (cls === 'school') {
    // 学校・公共: 教室の横長の連窓と、階ごとの庇の線
    for (const ed of edges) {
      if (ed.L < 3 || ed.clear < 0.8) continue;
      const long = ed.L > 9;
      const n = Math.max(1, Math.round(ed.L / (long ? 4.5 : 3.6)));
      const p = ed.L / n;
      for (let f = 0; f < floors; f++) {
        const y = baseY + f * floorH;
        const h = Math.min(1.75, floorH - 1.5);
        if (h < 0.6) continue;
        for (let c = 0; c < n; c++) if (long || rnd() < 0.5) windowAt(ed, p * (c + 0.5), y + 0.95, long ? p - 0.55 : 1.6, h);
        if (long && f > 0) box(ed, ed.L / 2, 0, y - 0.05, ed.L - 0.1, 0.14, 0.45, shade(k.wall, 0.95), 'balcony');
      }
    }
    return rooftop(k, rnd);
  }

  // 共同住宅・事務所
  const apt = cls === 'apartment';
  const balcony = apt ? [...open].sort((p, q) => q.L * (1.3 + q.south) - p.L * (1.3 + p.south))[0] ?? null : null;
  /** 廊下の面: バルコニーの反対側 */
  const corridor = balcony ? open.find((e) => e !== balcony && e.out.e * balcony.out.e + e.out.n * balcony.out.n < -0.9 && e.L > balcony.L * 0.5) ?? null : null;
  const curtain = !apt && rnd() < 0.5;
  const rail = rnd() < 0.35 ? '#8f989d' : null;
  for (const ed of edges) {
    if (ed.L < 2.4 || ed.clear < 0.55) continue;
    const shop = ed === front && k.storefront && floorH > 2.5;
    if (shop) shopfront(ed);
    const cols = Math.max(1, Math.round((ed.L - 0.5) / (apt ? 3.4 : ed === front ? (curtain ? 2.1 : 2.6) : 3.4)));
    const pitch = ed.L / cols;
    const main = ed === front || ed === balcony;
    const skip = Array.from({ length: cols }, () => !main && rnd() < (apt ? 0.3 : 0.25));
    for (let f = shop ? 1 : 0; f < floors; f++) {
      const y = baseY + f * floorH;
      for (let c = 0; c < cols; c++) {
        const s = pitch * (c + 0.5);
        if (ed === balcony) windowAt(ed, s, y + 0.12, Math.min(2.5, pitch - 0.6), Math.min(2.05, floorH - 0.5));
        else if (ed === corridor) {
          // 廊下側: 玄関の戸と小窓
          if (!o.plain) box(ed, s - pitch * 0.22, 0, y + 0.05, 0.85, 2.0, 0.05, '#6c6158', 'door');
          windowAt(ed, s + pitch * 0.2, y + 1.15, 0.9, 0.9, { split: false });
        } else if (skip[c]) continue;
        else if (!apt && ed === front) windowAt(ed, s, y + (curtain ? 0.75 : 0.95), pitch - (curtain ? 0.22 : 0.8), Math.min(curtain ? 1.95 : 1.45, floorH - 1.25), { split: pitch > 1.9 });
        else windowAt(ed, s, y + 1.05, Math.min(apt ? 1.2 : 1.6, pitch - 0.6), Math.min(1.15, floorH - 1.5));
      }
      if (ed === balcony && f > 0) {
        const d = Math.min(1.25, ed.clear - 0.8);
        box(ed, ed.L / 2, 0, y - 0.12, ed.L - 0.1, 0.18, d, shade(k.wall, 0.93), 'balcony');
        box(ed, ed.L / 2, d - 0.1, y + 0.06, ed.L - 0.1, 1.05, 0.1, rail ?? (f % 2 ? k.wall : shade(k.wall, 0.97)), 'balcony');
        if (!o.plain) for (let c = 0; c <= cols; c++) box(ed, clamp(pitch * c, 0.1, ed.L - 0.1), 0, y - 0.1, 0.1, floorH - 0.1, d - 0.05, shade(k.wall, 0.96), 'balcony');
      }
      if (ed === corridor && f > 0) {
        const d = Math.min(1.2, ed.clear - 0.6);
        box(ed, ed.L / 2, 0, y - 0.12, ed.L - 0.1, 0.18, d, shade(k.wall, 0.9), 'balcony');
        box(ed, ed.L / 2, d - 0.1, y + 0.06, ed.L - 0.1, 1.05, 0.08, shade(k.wall, 0.96), 'balcony');
      }
    }
    // 共同住宅の入口: 道側の 1 階の端に、庇と戸
    if (ed === front && apt && !shop && floors >= 3 && ed !== balcony) {
      const s = ed.L > 5 ? 1.8 : ed.L / 2;
      box(ed, s, 0, baseY + 0.05, 1.8, 2.2, 0.06, '#5a6064', 'door');
      box(ed, s, 0, baseY + 2.45, 2.8, 0.18, 1.3, shade(k.wall, 0.8), 'canopy');
    }
  }
  rooftop(k, rnd);
}

/** 屋上の設備: 階段室（塔屋）・受水槽・室外機。影の計算の高さは変えないので、塔屋は立ち上がりの内側の低い箱だけ */
function rooftop(k: HouseLook, rnd: () => number) {
  if (k.parapet <= 0) return;
  const r = boundRect(k.ring);
  const area = r.long * r.short;
  if (area < 90) return;
  const n = Math.min(6, 1 + Math.floor(area / 110));
  const y = k.wallTopY - k.parapet;
  for (let i = 0; i < n; i++) {
    const s = (rnd() - 0.5) * r.long * 0.62;
    const t = (rnd() - 0.5) * r.short * 0.5;
    const c = { e: r.c.e + r.u.e * s - r.u.n * t, n: r.c.n + r.u.n * s + r.u.e * t };
    if (!inRing(c, k.ring)) continue;
    k.boxes.push({ c, y, u: r.u, lx: 0.9 + rnd() * 1.5, ly: 0.8 + rnd() * 0.7, lz: 0.8 + rnd() * 0.8, color: rnd() < 0.6 ? '#c9c8c3' : '#aeb2b3', prov: 'assumed', part: 'rooftop' });
  }
}
