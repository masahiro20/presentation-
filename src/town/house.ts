/**
 * 建物 1 棟の見た目の割り付け（three に依らない純粋な関数）: 屋根の掛け方・外壁の色と仕上げ・窓・玄関・バルコニー・樋。
 * 足元の輪郭・高さは実測（PLATEAU・国土地理院）。屋根の色と形は航空写真から。残りは推測（日本の住宅の決まりから、建物の鍵を種に割り付ける）
 */
import { area2, boundRect, clamp, coverRects, hashSeed, inRing, rng, tidyRing } from './geom';
import { readRoofKind, type RoofRead } from './photoRead';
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

export type HouseClass = 'house' | 'apartment' | 'block';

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
  /** 形が実データの屋根・壁 */
  solid: TownBuilding['solid'] | null;
  /** 陸屋根のパラペットの高さ（wallTopY の上に立ち上がる分は含めない） */
  parapet: number;
  boxes: Box[];
  panes: Pane[];
  /** 玄関のある辺（道路側）と玄関の位置 */
  door: { p: EN; out: EN } | null;
  seed: number;
  prov: { outline: Provenance; height: Provenance; roofKind: Provenance; roofColor: Provenance; wall: Provenance; openings: Provenance };
}

/** 外壁の色（低い彩度。日本の住宅地に多い順に重み） */
const HOUSE_WALLS: [string, number][] = [
  ['#e6e2d9', 20], ['#dcd4c4', 18], ['#cfc6b6', 14], ['#d9d9d5', 12], ['#c3beb4', 9], ['#e3d8c1', 9], ['#b5a894', 6], ['#a3a19c', 5], ['#8d8274', 3], ['#686765', 4], ['#4e4f51', 3],
];
const BLOCK_WALLS: [string, number][] = [['#d8d6d0', 20], ['#cbc7bd', 14], ['#e2dfd7', 14], ['#b9b7b1', 9], ['#c9bba4', 8], ['#a99a86', 5], ['#9fa4a6', 5]];
/** 2 色使いの 1 階（または 2 階）の濃い方 */
const ACCENTS = ['#8a7865', '#6f6a64', '#9b8f80', '#7c6350', '#575759', '#a79a86'];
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

export function classOf(b: { usage?: string; storeys?: number; ring: EN[]; height: number }): HouseClass {
  const area = Math.abs(area2(b.ring)) / 2;
  const u = b.usage ?? '';
  const st = b.storeys ?? Math.round(b.height / 3);
  if (/共同住宅/.test(u) && (st >= 3 || area > 180)) return 'apartment';
  if (/住宅/.test(u) && st <= 3 && area <= 330) return 'house';
  if (u && !/住宅|不明/.test(u)) return area < 90 && st <= 2 ? 'house' : 'block';
  if (st >= 4 && area > 160) return 'apartment';
  return area <= 230 && b.height <= 10.5 ? 'house' : 'block';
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
    if (cls !== 'house' || area > 260 || main.short > 13) return flat;
    if (area < 24 || b.height < 3.4) return flat;
    if (read && read.kind === 'flat' && read.confidence > 0.45) return flat;
  }
  let kind: TownRoofKind = b.roofLocked ?? (read && read.kind !== 'flat' ? read.kind : b.height < 4.2 || rnd() < 0.45 ? 'hip' : 'gable');
  let ridgeLong = read && read.kind === 'gable' ? read.ridgeLong : true;
  if (b.roofLocked) ridgeLong = true;
  const prov: Provenance = b.roofLocked ? 'measured' : read && read.kind !== 'flat' ? 'photo' : 'assumed';
  // 4 寸勾配。棟は影の計算の形の最高点に合わせる（影の先端と屋根の棟が食い違わないように）
  const run = main.short / 2;
  let rise = known ? b.ridge! - b.eave! : clamp(run * 0.42, 0.7, 2.4);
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
  const cls = classOf(b);
  const R = planRoofs(b, ring, cls, o.photo, rng(seed ^ 0x51));
  const eave = R.eave;
  const floors = clamp(Math.round(b.storeys && eave / b.storeys > 2.2 && eave / b.storeys < 4.2 ? b.storeys : (eave - (cls === 'house' ? 0.3 : 0)) / (cls === 'house' ? 2.8 : 3.2)), 1, 40);
  const floorH = Math.min(cls === 'house' ? 3.1 : 4.2, eave / floors);
  const roofColor = b.roofColor ?? o.roofColor ?? ['#5f6165', '#77787a', '#6b625a', '#54585f'][Math.floor(rnd() * 4)];
  const style = b.solid ? (R.kind === 'flat' && cls !== 'house' ? 3 : roofStyleOf(roofColor, 'hip', rnd())) : roofStyleOf(roofColor, R.kind, rnd());
  const old = style === 0 ? rnd() < 0.75 : rnd() < 0.3;
  let wall = b.wallColor ?? pick(cls === 'house' ? HOUSE_WALLS : BLOCK_WALLS, rnd());
  if (old && !b.wallColor && cls === 'house') wall = ['#dcd3c0', '#d0c5b1', '#e0dbd0', '#c5b9a4', '#cfccc4'][Math.floor(rnd() * 5)];
  const wallStyle: WallStyle = cls === 'block' ? (eave > 7 || rnd() < 0.4 ? 4 : 3) : cls === 'apartment' ? (rnd() < 0.5 ? 2 : 4) : old ? (rnd() < 0.6 ? 0 : 1) : pick<WallStyle>([[1, 38], [0, 34], [2, 12], [3, 14]], rnd());
  const wallLow = cls === 'house' && !old && floors >= 2 && !b.wallColor && rnd() < 0.36 ? ACCENTS[Math.floor(rnd() * ACCENTS.length)] : null;
  const look: HouseLook = {
    id: b.id,
    skip: b.skip,
    cls,
    ring,
    bottomY: b.bottomY,
    baseY: b.baseY,
    wallTopY: b.baseY + eave,
    floors,
    floorH,
    wall,
    wallLow,
    wallStyle,
    roofColor,
    roofStyle: style,
    roofs: R.pieces,
    solid: b.solid ?? null,
    parapet: R.kind === 'flat' ? (cls === 'house' ? 0.25 : 0.4) : 0,
    boxes: [],
    panes: [],
    door: null,
    seed,
    prov: { outline: 'measured', height: 'measured', roofKind: b.solid ? 'measured' : R.prov, roofColor: b.roofColor || o.roofColor ? 'photo' : 'assumed', wall: b.wallColor ? 'photo' : 'assumed', openings: 'assumed' },
  };
  if (b.far || b.skip || ring.length < 3) return look;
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
  /** 窓 1 つ: 枠（壁から 5 cm 出る）とガラス 2 枚（引き違い）。上に小庇やシャッターの箱 */
  const windowAt = (ed: Edge, s: number, y: number, w: number, h: number, opt: { shutter?: boolean; hood?: boolean; split?: boolean } = {}) => {
    box(ed, s, 0, y - 0.05, w + 0.1, h + 0.1, 0.05, sash, 'window');
    const tone = rnd() < 0.36 ? 0.3 + rnd() * 0.3 : rnd() * 0.1;
    const split = opt.split ?? w > 1;
    // 引き違いの召し合わせを見せるため、2 枚の間を少し空ける
    const n = split ? 2 : 1;
    for (let i = 0; i < n; i++) k.panes.push({ c: at(ed, s + (i - (n - 1) / 2) * (w / n), 0.058), y, u: ed.u, w: w / n - 0.045, h: h - 0.03, tone: clamp(tone + (rnd() - 0.5) * 0.1, 0, 1) });
    if (opt.shutter) box(ed, s, 0, y + h + 0.03, w + 0.22, 0.26, 0.2, sash === SASH.black ? '#55565a' : '#d6d3ca', 'shutter');
    else if (opt.hood) box(ed, s, 0, y + h + 0.12, w + 0.3, 0.05, 0.4, trim, 'hood');
  };

  if (k.cls === 'house') {
    // 玄関: 道路に一番近い辺（1.6 m 以上）
    const front = edges.filter((e) => e.L > 1.7 && e.clear > 1).sort((p, q) => q.road - p.road)[0] ?? null;
    let doorS = -1;
    if (front) {
      doorS = front.L < 3.2 ? front.L / 2 : (rnd() < 0.5 ? 1 : -1) > 0 ? 1.15 + rnd() * 0.5 : front.L - 1.15 - rnd() * 0.5;
      const dc = old ? '#5c4a3b' : ['#4a3b31', '#3c3d40', '#7a5f48', '#2f3336'][Math.floor(rnd() * 4)];
      box(front, doorS, 0, baseY, 1.7, 0.16, 1.1, '#a9a69f', 'porch');
      box(front, doorS, 0, baseY + 0.16, 1.02, 2.22, 0.06, sash, 'door');
      box(front, doorS, 0.06, baseY + 0.18, 0.9, 2.16, 0.02, dc, 'door');
      if (floorH > 2.55) box(front, doorS, 0, baseY + 2.52, 1.9, 0.13, 1.0, trim, 'canopy');
      if (rnd() < 0.6) windowAt(front, clamp(doorS + (doorS > front.L / 2 ? -0.95 : 0.95), 0.5, front.L - 0.5), baseY + 0.75, 0.32, 1.45, { split: false });
      k.door = { p: at(front, doorS), out: front.out };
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
      const cols = Math.max(1, Math.floor((ed.L - 0.5) / (2.75 + rnd() * 0.5)));
      const pitch = ed.L / cols;
      for (let c = 0; c < cols; c++) {
        const s0 = pitch * (c + 0.5) + (rnd() - 0.5) * Math.max(0, pitch - 2.4) * 0.6;
        const r = rnd();
        const choose = (q: number): WinKind | null =>
          ed.clear < 1.3
            ? q < 0.42 ? 'small' : q < 0.55 ? 'slit' : null
            : ed.south > 0.45
              ? q < 0.62 ? 'big' : q < 0.93 ? 'mid' : null
              : ed === front
                ? q < 0.34 ? 'mid' : q < 0.55 ? 'half' : q < 0.76 ? 'slit' : null
                : q < 0.22 ? 'mid' : q < 0.4 ? 'half' : q < 0.72 ? 'small' : null;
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
            windowAt(ed, s, baseY + f * floorH + W.sill, w, W.h, { split: false });
            if (pitch > 2.2 && rnd() < 0.6) windowAt(ed, clamp(s + 0.75, 0.4, ed.L - 0.4), baseY + f * floorH + W.sill, w, W.h, { split: false });
            continue;
          }
          const y = baseY + f * floorH + W.sill + (f === 0 ? 0.35 : 0.05);
          const h = Math.min(W.h, baseY + (f + 1) * floorH - 0.2 - y);
          if (h < 0.5) continue;
          windowAt(ed, s, y, w, h, { shutter: (kind === 'big' || kind === 'mid') && f === 0 && rnd() < 0.55, hood: old && rnd() < 0.6 && ed.clear > 1.2 });
        }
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

  // 集合住宅・店舗・事務所: 階ごとに同じ窓が並ぶ
  const open = [...edges].filter((e) => e.L > 4 && e.clear > 2.2);
  const balcony = k.cls === 'apartment' ? open.sort((p, q) => q.L * (1.3 + q.south) - p.L * (1.3 + p.south))[0] ?? null : null;
  const front = [...edges].filter((e) => e.L > 3 && e.clear > 1.5).sort((p, q) => q.road - p.road)[0] ?? null;
  for (const ed of edges) {
    if (ed.L < 2.4 || ed.clear < 0.8) continue;
    const bay = ed === balcony ? 3.6 : k.cls === 'apartment' ? 3.6 : 2.7;
    const cols = Math.max(1, Math.round((ed.L - 0.6) / bay));
    const pitch = ed.L / cols;
    const skip = Array.from({ length: cols }, () => rnd() < (ed === front || ed === balcony ? 0.08 : 0.38));
    for (let f = 0; f < floors; f++) {
      const y = baseY + f * floorH;
      for (let c = 0; c < cols; c++) {
        const s = pitch * (c + 0.5);
        if (skip[c]) continue;
        if (ed === balcony) windowAt(ed, s, y + 0.15, Math.min(2.5, pitch - 0.5), 2.0);
        else if (k.cls === 'block' && f === 0 && ed === front && floorH > 2.6) windowAt(ed, s, y + 0.2, Math.min(2.3, pitch - 0.25), Math.min(2.3, floorH - 0.6));
        else windowAt(ed, s, y + 1.0, Math.min(k.cls === 'block' ? 1.8 : 0.9, pitch - 0.5), Math.min(1.2, floorH - 1.4));
      }
      if (ed === balcony && f > 0) {
        box(ed, ed.L / 2, 0, y - 0.1, ed.L - 0.1, 0.18, 1.25, shade(k.wall, 0.9), 'balcony');
        box(ed, ed.L / 2, 1.15, y - 0.1, ed.L - 0.1, 1.22, 0.1, f % 2 ? k.wall : shade(k.wall, 0.97), 'balcony');
        for (let c = 0; c <= cols; c++) box(ed, clamp(pitch * c, 0.1, ed.L - 0.1), 0, y - 0.1, 0.1, floorH - 0.1, 1.2, shade(k.wall, 0.94), 'balcony');
      }
    }
  }
  if (k.parapet > 0) {
    // 屋上の設備: 受水槽・室外機の箱（大きい屋根だけ）
    const r = boundRect(ring);
    if (r.long * r.short > 140) {
      const n = Math.min(4, Math.floor((r.long * r.short) / 130));
      for (let i = 0; i < n; i++) {
        const s = (rnd() - 0.5) * r.long * 0.55;
        const t = (rnd() - 0.5) * r.short * 0.45;
        const c = { e: r.c.e + r.u.e * s - r.u.n * t, n: r.c.n + r.u.n * s + r.u.e * t };
        if (!inRing(c, ring)) continue;
        k.boxes.push({ c, y: k.wallTopY, u: r.u, lx: 1.2 + rnd() * 1.2, ly: 0.9 + rnd() * 0.7, lz: 1.0 + rnd() * 0.6, color: '#c9c8c3', prov: 'assumed', part: 'rooftop' });
      }
    }
  }
}
