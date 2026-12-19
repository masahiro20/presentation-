/**
 * 窓の高さ・種類の決め直し（平面図に高さの根拠が無い窓だけ）
 *
 * 平面図には窓の高さが無い。これまでは「部屋の種類と幅」だけで 1 つずつ決めていた（居間の幅 1.5m 以上 → 掃き出し、
 * ホール → 高窓、寝室の幅 1.4m 以上 → 高窓）ので、立ち上げた立面が設計として成り立たない所があった:
 *  - 2・3 階のバルコニーの無い外壁に、床までの掃き出し窓
 *  - 柱 1 本をはさんで並ぶ窓（連窓・角をまたぐコーナー窓）の下端がばらばら
 *  - 縁側の窓が天井際の高窓（座っても立っても庭が見えない）
 *  - 寝室の窓が高窓 1 つだけで、採光（床面積の 1/7）に足りない
 *
 * ここでは、家全体を見てから決め直す。根拠の順:
 *  1. 図面に書いてある高さ（サッシ記号・FL の注記・通り口の印・立面図・設計の 3D データ・造作）→ 変えない。並んだ窓の基準にもする
 *  2. 図面の言葉（室名「縁側」、設計士のメモ「窓前にベンチ」）
 *  3. 建築として成り立つ決まり（外に床の無い上の階は掃き出しにしない／並んだ窓は同じ高さ／居室は採光の取れる高さ）
 * 窓の数・位置・幅は変えない（高さと形だけ）。推定であることは変わらないので、決め直した数をお知らせに出す。
 * 立面図の窓の線（parser/elevationWindows.ts）はこのあとに当たり、読めた窓は図面どおりの高さで上書きされる
 */
import { OUTDOOR_TYPES, type Floor, type Opening, type Room, type RoomType, type Vec2, type Wall, type WindowStyle } from '../core/types';
import { pointInPolygon } from '../core/geometry';

/** 図面に高さの根拠（サッシ記号・FL の注記・通り口の印）がある窓。決まりで決め直さない */
const evidence = new WeakSet<Opening>();
export function markWindowEvidence(o: Opening): void {
  evidence.add(o);
}

/** 採光を見る部屋（居室） */
const HABITABLE: readonly RoomType[] = ['ldk', 'living', 'dining', 'japanese', 'bedroom', 'kids', 'study'];
/** 小窓・くもりガラスにする部屋（となりの部屋の窓と高さをそろえない） */
const WET: readonly RoomType[] = ['bath', 'toilet', 'washroom', 'closet', 'storage'];
/** 通るための空間（階段・ホール・吹抜・玄関）。窓は光を入れる高窓が基本で、居室の窓とは別に決める */
const PASSAGE: readonly RoomType[] = ['hall', 'stairs', 'void', 'entrance'];
/** 窓の高さをそろえる相手か: 同じ部屋、または同じ種類の空間どうし（居室と居室、階段・ホール・吹抜どうし）。水まわり・収納は同じ部屋だけ */
function sameKindOfSpace(a: Room, b: Room): boolean {
  if (a === b) return true;
  if (WET.includes(a.type) || WET.includes(b.type)) return false;
  return PASSAGE.includes(a.type) === PASSAGE.includes(b.type);
}
/** 並んだ窓とみなす間隔: 同じ通りでは端と端が 300mm 以内（柱 1 本・方立）、角をまたぐときは 450mm 以内 */
const RUN_GAP = 300;
const CORNER_GAP = 450;
/** 窓の外に向かい合う壁を探す距離（バルコニーの奥行き。mm） */
const FACING_WALL_REACH = 3000;
/** 縁側（庭に向いて開く板の間） */
const ENGAWA = /縁側|広縁|濡れ?縁/;
/** 窓の前に座る所を作るメモ（「窓前にベンチを設けても素敵です」） */
const SEAT_BY_WINDOW = /窓(前|辺|際|ぎわ|の前|のそば)[^。！!?？]{0,14}(ベンチ|腰掛|こしかけ)|(ベンチ|腰掛)[^。！!?？]{0,14}窓/;
/** メモの文字の位置から、その窓までの距離（引き出し線の先。mm） */
const MEMO_REACH = 3000;

interface Win {
  f: Floor;
  o: Opening;
  /** 窓の両端と真ん中（図面座標） */
  p0: Vec2;
  p1: Vec2;
  c: Vec2;
  u: Vec2;
  width: number;
  inside: Room;
  /** 外に床（バルコニー・デッキ・テラス・ポーチ）があるか。1 階は地面があるので true */
  floorOutside: boolean;
  /** 決まりで決め直してよい窓（図面の根拠が無い外の窓） */
  free: boolean;
}

const koshi = { windowStyle: 'koshi' as WindowStyle, sill: 900, height: 1100 };
const high = { windowStyle: 'high' as WindowStyle, sill: 1300, height: 700 };
const full = { windowStyle: 'hakidashi' as WindowStyle, sill: 0, height: 2200 };

/** 床まである窓（掃き出し・床からの FIX） */
const toFloor = (o: Opening) => o.windowStyle === 'hakidashi' || (o.sill < 300 && o.height >= 1800);

/** p から向き d（単位ベクトル）へ伸ばした線が、reach 以内で線分 a-b に当たるか */
function rayHits(p: Vec2, d: Vec2, a: Vec2, b: Vec2, reach: number): boolean {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const den = d.x * ey - d.y * ex;
  if (Math.abs(den) < 1e-9) return false;
  const t = ((a.x - p.x) * ey - (a.y - p.y) * ex) / den;
  const s = ((a.x - p.x) * d.y - (a.y - p.y) * d.x) / den;
  return t > 0 && t <= reach && s >= 0 && s <= 1;
}

/** 外に面した窓と、その室内側の部屋・外の床の有無 */
function collect(floors: Floor[]): Win[] {
  const wins: Win[] = [];
  for (const f of floors) {
    const wallById = new Map<string, Wall>(f.walls.map((w) => [w.id, w]));
    const roomAt = (p: Vec2) => f.rooms.find((r) => r.polygon.length >= 3 && pointInPolygon(p, r.polygon)) ?? null;
    const outdoor = (r: Room | null) => !!r && OUTDOOR_TYPES.includes(r.type);
    for (const o of f.openings) {
      if (o.kind !== 'window' || o.interior) continue;
      const w = wallById.get(o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const n = { x: -u.y, y: u.x };
      const t = (o.t0 + o.t1) / 2;
      const c = { x: w.a.x + u.x * t, y: w.a.y + u.y * t };
      const at = (sg: number, d: number) => roomAt({ x: c.x + n.x * sg * (w.thickness / 2 + d), y: c.y + n.y * sg * (w.thickness / 2 + d) });
      const a = at(1, 150);
      const b = at(-1, 150);
      // 外の向き: 外壁はその向き。間仕切り扱いの壁（入隅・坪庭・バルコニーとの間）は、屋外の区画か、部屋の無い側
      let outSign: 1 | -1 | 0 = w.exterior && w.outsideSign ? w.outsideSign : 0;
      if (!outSign) outSign = outdoor(a) && !outdoor(b) ? 1 : outdoor(b) && !outdoor(a) ? -1 : !a && b ? 1 : !b && a ? -1 : 0;
      if (!outSign) continue;
      const inside = outSign > 0 ? b : a;
      // 室内の部屋が読めていない窓・屋外の区画の側から見た窓（バルコニーの手すりの線を壁と窓に読んだ所など）は対象外
      if (!inside || outdoor(inside)) continue;
      const sg = outSign;
      // 外に床があるか: 屋外の区画（バルコニー・デッキ）が読めている。読めていなくても、窓の外 3m 以内に同じ階の壁（手すり壁・袖壁）が
      // 向かい合っていれば、囲われた屋外（区画として読めなかったバルコニー）かもしれないので「床が無い」とは言い切らない
      const floorOutside =
        f.level <= 1 ||
        [150, 500, 900].some((d) => outdoor(at(sg, d))) ||
        [0.25, 0.5, 0.75].some((k) => {
          const tk = o.t0 + (o.t1 - o.t0) * k;
          const from = { x: w.a.x + u.x * tk + n.x * sg * (w.thickness / 2 + 50), y: w.a.y + u.y * tk + n.y * sg * (w.thickness / 2 + 50) };
          return f.walls.some((q) => q !== w && rayHits(from, { x: n.x * sg, y: n.y * sg }, q.a, q.b, FACING_WALL_REACH));
        });
      wins.push({
        f,
        o,
        p0: { x: w.a.x + u.x * o.t0, y: w.a.y + u.y * o.t0 },
        p1: { x: w.a.x + u.x * o.t1, y: w.a.y + u.y * o.t1 },
        c,
        u,
        width: o.t1 - o.t0,
        inside,
        floorOutside,
        free: !o.heightFrom && !evidence.has(o),
      });
    }
  }
  return wins;
}

/** 並んだ窓（連窓・コーナー窓）か: 同じ階の同じ種類の空間で、端と端が柱 1 本ぶんしか離れていない */
function adjacent(a: Win, b: Win): boolean {
  if (a.f !== b.f || !sameKindOfSpace(a.inside, b.inside)) return false;
  const parallel = Math.abs(a.u.x * b.u.x + a.u.y * b.u.y) > 0.9;
  if (parallel) {
    // 同じ通りに並ぶ（壁芯のずれ 120mm まで）
    const off = Math.abs((b.c.x - a.c.x) * -a.u.y + (b.c.y - a.c.y) * a.u.x);
    if (off > 120) return false;
  }
  const lim = parallel ? RUN_GAP : CORNER_GAP;
  for (const p of [a.p0, a.p1]) for (const q of [b.p0, b.p1]) if (Math.hypot(p.x - q.x, p.y - q.y) <= lim) return true;
  return false;
}

/** 並んだ窓の組（1 つだけの窓も 1 組） */
function runs(wins: Win[]): Win[][] {
  const parent = wins.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < wins.length; i++) for (let j = i + 1; j < wins.length; j++) if (adjacent(wins[i], wins[j])) parent[find(i)] = find(j);
  const by = new Map<number, Win[]>();
  wins.forEach((w, i) => by.set(find(i), [...(by.get(find(i)) ?? []), w]));
  return [...by.values()];
}

/** 仕様の「サッシ上端＝天井」で立ち上げたときのガラスの高さ（mm）。図面どおりの高さの窓はそのまま */
function shownHeight(o: Opening, ceiling: number): number {
  if (o.heightFrom) return o.height;
  if (o.windowStyle === 'small' || o.windowStyle === 'high') return Math.min(o.height, ceiling - 300);
  return ceiling - Math.min(o.sill, ceiling - 400);
}

export interface WindowHeightResult {
  /** 決め直した窓の数（決まりごと） */
  engawa: number;
  memo: number;
  roomKind: number;
  noFloor: number;
  aligned: number;
  daylight: number;
  /** お知らせ（社内向け） */
  notes: string[];
}

/**
 * 窓の高さ・種類を、家全体を見て決め直す（floors を書き換える）。
 * globalThis.__NO_WINDOW_RULES で元の動き（部屋の種類と幅だけ）
 */
export function settleWindowHeights(floors: Floor[]): WindowHeightResult {
  const res: WindowHeightResult = { engawa: 0, memo: 0, roomKind: 0, noFloor: 0, aligned: 0, daylight: 0, notes: [] };
  if ((globalThis as { __NO_WINDOW_RULES?: boolean }).__NO_WINDOW_RULES) return res;
  const wins = collect(floors);
  const free = wins.filter((w) => w.free);
  if (!free.length) return res;

  // 1) 居室なのに、水まわり・収納用の小窓（腰高 1,400・高さ 600・くもりガラス）のままの窓 → 居室の窓に
  //    （窓を決めたあとで部屋の用途が決まり直した所。食堂の南の FIX 2 枚が、くもりガラスの小窓になっていた）
  for (const w of free) {
    if (w.o.windowStyle !== 'small' || !HABITABLE.includes(w.inside.type)) continue;
    Object.assign(w.o, w.width >= 1400 ? high : koshi);
    res.roomKind++;
  }

  // 2) 縁側の窓は、庭に向いて床まで開く（1 階だけ。これまではホール扱いで天井際の高窓）
  for (const w of free) {
    if (w.f.level !== 1 || !ENGAWA.test(w.inside.name) || w.width < 700 || toFloor(w.o)) continue;
    Object.assign(w.o, full);
    res.engawa++;
  }

  // 3) 設計士のメモ「窓前にベンチ」: いちばん近い窓を、座って外が見える腰窓に（高窓・小窓のままにしない）
  for (const f of floors) {
    for (const note of f.notes ?? []) {
      if (!SEAT_BY_WINDOW.test(note.text)) continue;
      const near = free
        .filter((w) => w.f === f && !WET.includes(w.inside.type))
        .map((w) => ({ w, d: Math.hypot(w.c.x - note.x, w.c.y - note.y) }))
        .filter((q) => q.d <= MEMO_REACH)
        .sort((p, q) => p.d - q.d)[0]?.w;
      if (!near || (near.o.windowStyle !== 'high' && near.o.windowStyle !== 'small')) continue;
      Object.assign(near.o, koshi);
      res.memo++;
    }
  }

  // 4) 上の階で、外にバルコニー・床の無い窓は掃き出しにしない（腰窓にする）
  for (const w of free) {
    if (w.f.level < 2 || w.floorOutside || !toFloor(w.o)) continue;
    Object.assign(w.o, koshi);
    res.noFloor++;
  }

  // 5) 並んだ窓（連窓・コーナー窓）は同じ高さ。基準は、図面に高さの根拠がある窓 → いちばん幅の広い窓（同じ幅なら下端の低い方）
  const groups = runs(wins);
  const groupOf = new Map<Win, Win[]>();
  for (const g of groups) for (const w of g) groupOf.set(w, g);
  for (const g of groups) {
    if (g.length < 2 || !g.some((w) => w.free)) continue;
    const ref = g.slice().sort((p, q) => Number(q.free === false) - Number(p.free === false) || q.width - p.width || p.o.sill - q.o.sill)[0];
    for (const w of g) {
      if (w === ref || !w.free) continue;
      if (w.o.sill === ref.o.sill && w.o.height === ref.o.height && w.o.windowStyle === ref.o.windowStyle) continue;
      // 外に床の無い上の階の窓は、基準が掃き出しでも床まで下げない
      if (toFloor(ref.o) && w.f.level >= 2 && !w.floorOutside) continue;
      w.o.sill = ref.o.sill;
      w.o.height = ref.o.height;
      w.o.windowStyle = ref.o.windowStyle;
      if (ref.o.heightFrom) w.o.heightFrom = ref.o.heightFrom;
      res.aligned++;
    }
  }

  // 6) 居室の採光: 外の窓のガラスの面積が床面積の 1/7 に足りない部屋は、高窓を腰窓にする（並んだ窓は一緒に）
  for (const f of floors) {
    for (const room of f.rooms) {
      if (!HABITABLE.includes(room.type)) continue;
      const mine = wins.filter((w) => w.f === f && w.inside === room);
      if (!mine.length) continue;
      const lit = () => mine.reduce((s, w) => s + (w.width * shownHeight(w.o, f.ceilingHeight)) / 1e6, 0);
      const cands = mine.filter((w) => w.free && w.o.windowStyle === 'high').sort((p, q) => q.width - p.width);
      for (const w of cands) {
        if (lit() >= room.area / 7) break;
        if (w.o.windowStyle !== 'high') continue;
        for (const m of groupOf.get(w) ?? [w]) {
          if (!m.free || m.o.windowStyle !== 'high') continue;
          Object.assign(m.o, koshi);
          res.daylight++;
        }
      }
    }
  }

  const parts = [
    res.noFloor ? `上の階でバルコニーの無い掃き出し窓 ${res.noFloor} か所を腰窓に` : '',
    res.aligned ? `並んだ窓 ${res.aligned} か所の高さを隣の窓と同じに` : '',
    res.daylight ? `採光（床面積の 1/7）のため高窓 ${res.daylight} か所を腰窓に` : '',
    res.engawa ? `縁側の窓 ${res.engawa} か所を床までの窓に` : '',
    res.memo ? `メモ「窓前にベンチ」の脇の窓 ${res.memo} か所を腰窓に` : '',
    res.roomKind ? `居室の小窓 ${res.roomKind} か所を居室向けの窓（腰窓・高窓）に` : '',
  ].filter(Boolean);
  if (parts.length) res.notes.push(`窓の高さ（平面図に記載が無いので推定）: ${parts.join('、')}しました。立面図を一緒に読み込むか、方眼・3D の「窓・戸」で直せます`);
  return res;
}
