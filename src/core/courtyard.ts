/**
 * 中庭は空に開く（three 非依存）
 *
 * 中庭・坪庭・光庭（室名に「庭」の付く屋外の区画）は、壁だけが 1 階から屋根まで立ち上がり、上には何も無い:
 * 上の階の床も、天井も、屋根も張らない。上の階の図面は、中庭の真上を
 *   - 何も描かない（外形の外）
 *   - 「中庭」「吹抜」と書く
 *   - 室名を書かずに、窓のある壁で囲むだけ
 * のどれかで描く。読み取りは、囲まれた区画に室名が無いと隣の部屋から名前を推定する（洋室・ホール・WIC）ので、
 * そのまま立ち上げると、中庭の上に 2 階の床・天井・屋根が掛かり、木が床を突き抜け、空中にベッドが置かれる。
 *
 * ここでは、立ち上げる直前の建物モデルを「中庭の柱（中庭の形を上へ延ばした範囲）が屋根まで抜けた形」に直す:
 *   - 上の階の、中庭の真上にある「部屋ではない区画」を外し、その形を外形から切り取る（床・天井・屋根・軒天は外形に沿って張るので、まとめて無くなる）
 *   - その区画に面した建具（室内の引戸として読めていた窓の記号）は、外の窓にする
 *   - 1 階の中庭そのものが外形の中に残っているとき（方眼で部屋の用途を中庭に変えたとき）は、外形から切り取る
 * 真上に部屋が描かれている所（室名がある・開き戸や通り口でつながる）は、屋根のある庭（ピロティ）として今のまま。
 *
 * 壁は書き換えない（3D の道具が壁の id で図面のモデルを直すため）。中庭に面した壁を外壁として立てるのは、
 * 3D で壁を区間に分ける所（splitWallAtCourt）で行う。
 *
 * 中庭の無い建物では、受け取ったモデルをそのまま返す（何も変えない）。`globalThis.__NO_COURT_OPEN = true` で元の動き。
 */
import { OUTDOOR_TYPES, type BuildingModel, type Floor, type Opening, type Room, type Vec2, type Wall } from './types';
import { distPointSegment, insideLoops, interiorPoint, isHoleLoop, pointInPolygon, polygonArea, removeCollinear } from './geometry';
import { polygonToRects, rectArea, rectsMinus, type Rect } from './rects';

/** 中庭の名前（labels.ts が屋外の区画 'balcony' にする「中庭・坪庭・光庭・ライトコート・庭」） */
const COURT_NAME = /庭|COURT|ライトコート|パティオ/i;

/** 中庭（上は空）の印か名前のある区画か（方眼で用途を「中庭」にした区画・室名に「庭」の付く区画）。type は見ない */
export function courtMarked(r: Pick<Room, 'name' | 'court'>): boolean {
  return !!r.court || COURT_NAME.test(r.name ?? '');
}

/** 空に開く庭として作る区画か（方眼で用途を「中庭」にした屋外の区画・室名に「庭」の付く屋外の区画） */
export function isCourtyardRoom(r: Room): boolean {
  return r.type === 'balcony' && courtMarked(r) && r.polygon.length >= 3;
}

/** 上の階の、中庭の真上の区画の名前（お客様が見る図面・一覧に出る） */
export const SKY_LABEL = '中庭（上は空）';

/** その階の「空に開いた範囲」と、壁の立ち上げに使う情報。openCourtyards が階ごとに覚える */
interface CourtInfo {
  /** 空に開いた範囲（1 階の中庭の形・上の階で外した区画の形）。mm */
  regions: Vec2[][];
  /** すぐ上の階の壁（庭の囲いが上の階にも続くかを見る） */
  upperWalls: Wall[];
  /** 上の階の床までの高さ（mm）。いちばん上の階は 0 */
  storeyMm: number;
  /** この階の上に載る中庭（地下の上の中庭など）の形。この階の屋根はここに掛けない（中庭の床の上に下の階の屋根が出る） */
  under: Vec2[][];
  /** この階で外した区画（中庭の真上の、床も屋根も無い区画）と、図面に書く名前 */
  above: SkyMark[];
}
/** 空に開いた区画の形と、図面に書く名前 */
export interface SkyMark {
  polygon: Vec2[];
  label: string;
}
const courtInfo = new WeakMap<Floor, CourtInfo>();
/** openCourtyards が作った階（外した区画・切り取った外形を持つ）。もう一度通しても、覚えた「空に開いた範囲」を残す */
const derived = new WeakSet<Floor>();

/** その階の空に開いた範囲（openCourtyards を通した階だけ。無ければ空） */
export function skyOpenRegions(f: Floor): Vec2[][] {
  return courtInfo.get(f)?.regions ?? [];
}

const disabled = () => !!(globalThis as { __NO_COURT_OPEN?: boolean }).__NO_COURT_OPEN;

/** この階の上に載る中庭の形（openCourtyards を通した階だけ）。屋根の升目（roofGrid の floorGrid）がこの範囲を除く */
export function courtsAbove(f: Floor): Vec2[][] {
  return disabled() ? [] : (courtInfo.get(f)?.under ?? []);
}

/** 階 level の、空に開いた区画を外したあとの部屋（輪切り・3D 間取り図の部屋名の札に使う。外した区画に札を出さない） */
export function roomsUnderSky(model: BuildingModel, level: number): Room[] {
  return openCourtyards(model).floors.find((f) => f.level === level)?.rooms ?? [];
}

/**
 * 数える建物（床面積・見積の数量・清書の平面図・DXF が使う形）。3D と同じ判定で、中庭の真上の「部屋ではない区画」を外した建物。
 * 床も屋根も無い所を、床面積・吹抜・屋根・床の仕上げに数えない。中庭の無い建物では、受け取ったモデルそのもの
 */
export function countedModel(model: BuildingModel): BuildingModel {
  return openCourtyards(model);
}

/** 数える階（countedModel の、同じ並びの階）。model の階でなければ、そのまま返す */
export function countedFloor(model: BuildingModel, f: Floor): Floor {
  const k = model.floors.indexOf(f);
  return k < 0 ? f : (openCourtyards(model).floors[k] ?? f);
}

/** その階で外した区画（中庭の真上）の形と名前（countedModel・openCourtyards を通した階だけ。無ければ空）。平面図が「中庭（上は空）」「吹抜（屋根なし）」と書く */
export function skyMarks(f: Floor): SkyMark[] {
  return courtInfo.get(f)?.above ?? [];
}

/** 開口 o（壁 w）が、空に開いた範囲（中庭・その真上）に面しているか。窓からの光の入口に数えるために使う */
export function openingFacesSky(f: Floor, w: Wall, o: Opening): boolean {
  const regions = skyOpenRegions(f);
  if (!regions.length) return false;
  const m = openingMid(w, o);
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const nx = (-(w.b.y - w.a.y) / L) * (w.thickness / 2 + 80);
  const ny = ((w.b.x - w.a.x) / L) * (w.thickness / 2 + 80);
  return regions.some((p) => pointInPolygon({ x: m.x + nx, y: m.y + ny }, p) || pointInPolygon({ x: m.x - nx, y: m.y - ny }, p));
}

function overlapArea(a: Rect[], b: Rect[]): number {
  let s = 0;
  for (const p of a)
    for (const q of b) {
      const w = Math.min(p.maxX, q.maxX) - Math.max(p.minX, q.minX);
      const h = Math.min(p.maxY, q.maxY) - Math.max(p.minY, q.minY);
      if (w > 0 && h > 0) s += w * h;
    }
  return s;
}
const areaOf = (rs: Rect[]) => rs.reduce((s, r) => s + rectArea(r), 0);

function distToPolygon(p: Vec2, poly: Vec2[]): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distPointSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

function roomAt(rooms: Room[], p: Vec2): Room | undefined {
  return rooms.find((r) => pointInPolygon(p, r.polygon));
}

/** 開口の中点（図面座標 mm） */
function openingMid(w: Wall, o: Opening): Vec2 {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const t = (o.t0 + o.t1) / 2 / L;
  return { x: w.a.x + (w.b.x - w.a.x) * t, y: w.a.y + (w.b.y - w.a.y) * t };
}

/** 区画 q の外まわりに面した開口（開口の中点が、q の辺から壁の厚み + 12cm 以内） */
function openingsFacing(f: Floor, poly: Vec2[]): { o: Opening; w: Wall }[] {
  const out: { o: Opening; w: Wall }[] = [];
  for (const o of f.openings) {
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    if (distToPolygon(openingMid(w, o), poly) <= w.thickness / 2 + 120) out.push({ o, w });
  }
  return out;
}

/**
 * 区画 q が、室内の部屋との境をすべて壁で囲まれているか（境の 85% 以上に壁がある。建具なしの通り口は壁に数えない）。
 * 手すりだけで仕切った吹抜（ホールから見下ろす室内の吹抜）は、中庭の上ではない
 */
function enclosedByWalls(f: Floor, q: Room): boolean {
  let need = 0;
  let have = 0;
  const P = q.polygon;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 50) continue;
    const ux = (b.x - a.x) / L;
    const uy = (b.y - a.y) / L;
    let nx = -uy;
    let ny = ux;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (pointInPolygon({ x: m.x + nx * 60, y: m.y + ny * 60 }, P)) [nx, ny] = [-nx, -ny];
    for (let s = 50; s < L; s += 100) {
      const p = { x: a.x + ux * s, y: a.y + uy * s };
      const other = roomAt(f.rooms, { x: p.x + nx * 250, y: p.y + ny * 250 });
      if (!other || other === q || OUTDOOR_TYPES.includes(other.type) || other.type === 'void') continue;
      need++;
      const wall = f.walls.find((w) => distPointSegment(p, w.a, w.b) <= w.thickness / 2 + 100);
      if (!wall) continue;
      const wl = Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y) || 1;
      const t = ((p.x - wall.a.x) * (wall.b.x - wall.a.x) + (p.y - wall.a.y) * (wall.b.y - wall.a.y)) / wl;
      if (f.openings.some((o) => o.wallId === wall.id && o.kind === 'open' && t >= o.t0 && t <= o.t1)) continue;
      have++;
    }
  }
  return need === 0 || have / need >= 0.85;
}

/** 上の階の区画の見え方: void = 吹抜の印／court = 「庭」の名か室名の無い屋外の区画／blank = 室名の無い区画（読み取りが名前を推定した区画・「室」）／null = 部屋 */
function aboveKind(q: Room): 'void' | 'court' | 'blank' | null {
  if (q.polygon.length < 3 || q.type === 'stairs') return null;
  const named = !q.inferred && q.name !== '室';
  if (q.type === 'void') return 'void';
  if (q.type === 'balcony') return courtMarked(q) || !named ? 'court' : null;
  return !OUTDOOR_TYPES.includes(q.type) && !named ? 'blank' : null;
}

/**
 * 上の階の区画 q は、中庭の真上の「部屋ではない区画」か。
 *  - 吹抜の印・「庭」の名の屋外の区画・室名の無い区画
 *  - 形のほとんど（85% 以上）が中庭の柱の中にあり、柱の残り（部屋が載らない所）の半分以上を占める
 *  - 室内の部屋との境がすべて壁（建具なしの通り口・開き戸でつながっていれば部屋）
 */
function isOpenAbove(f: Floor, q: Room, qr: Rect[], free: Rect[]): boolean {
  const kind = aboveKind(q);
  if (!kind) return false;
  const a = areaOf(qr);
  const ov = overlapArea(qr, free);
  if (a <= 0 || ov < a * 0.85 || ov < areaOf(free) * 0.5) return false;
  if (kind === 'court') return true;
  // 開き戸・建具なしの通り口が面していれば、人が出入りする部屋（納戸・ホールの一部）
  if (openingsFacing(f, q.polygon).some(({ o }) => o.kind === 'door' || o.kind === 'entrance' || o.kind === 'open' || o.kind === 'shutter')) return false;
  return enclosedByWalls(f, q);
}

/** 階の外形の面積（穴は引く）。mm² */
function loopsArea(loops: Vec2[][]): number {
  let s = 0;
  for (const l of loops) s += (isHoleLoop(l, loops) ? -1 : 1) * Math.abs(polygonArea(l));
  return s;
}

/**
 * 外形（穴あり）から多角形 P を切り取る。P は外形の中にあること（辺が外形の辺に重なってもよい）。
 *  - P が外形の辺に触れない: 穴の輪郭として足す
 *  - 触れる: 外形と P の辺を互いの頂点で区切り、重なる辺を打ち消して、残った辺をつなぎ直す（切り欠きになる）
 * 斜めの辺もそのまま残る。つなぎ直せないとき・面積が合わないときは、穴として足す（内外の判定は偶奇なので、切り取った範囲は外になる）
 */
export function subtractPolygon(loops: Vec2[][], P0: Vec2[], tol = 80): Vec2[][] {
  if (P0.length < 3 || !loops.length) return loops;
  if (!insideLoops(interiorPoint(P0), loops)) return loops;
  // 外形の頂点・辺の近くにある P の頂点は、そこへ寄せる（壁芯の読み取りの数 mm〜数 cm のずれ）
  const P = P0.map((p) => {
    let best: Vec2 | null = null;
    let bd = tol;
    for (const l of loops)
      for (const v of l) {
        const d = Math.hypot(v.x - p.x, v.y - p.y);
        if (d < bd) {
          bd = d;
          best = v;
        }
      }
    if (best) return { x: best.x, y: best.y };
    bd = tol;
    for (const l of loops)
      for (let i = 0; i < l.length; i++) {
        const a = l[i];
        const b = l[(i + 1) % l.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const L2 = dx * dx + dy * dy;
        if (L2 < 1) continue;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
        const q = { x: a.x + dx * t, y: a.y + dy * t };
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
    return best ?? { x: p.x, y: p.y };
  });
  const asHole = () => [...loops, P];
  const EPS = 1;
  type Seg = { a: Vec2; b: Vec2 };
  const segsOf = (l: Vec2[]): Seg[] => l.map((a, i) => ({ a, b: l[(i + 1) % l.length] })).filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > EPS);
  const A = loops.flatMap(segsOf);
  const B = segsOf(P);
  const touches = B.some((s) => A.some((t) => distPointSegment(s.a, t.a, t.b) < EPS)) || A.some((t) => B.some((s) => distPointSegment(t.a, s.a, s.b) < EPS));
  if (!touches) return asHole();
  const split = (segs: Seg[], pts: Vec2[]): Seg[] => {
    const out: Seg[] = [];
    for (const s of segs) {
      const dx = s.b.x - s.a.x;
      const dy = s.b.y - s.a.y;
      const L2 = dx * dx + dy * dy;
      const ts = [0, 1];
      for (const p of pts) {
        if (distPointSegment(p, s.a, s.b) >= EPS) continue;
        const t = ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / L2;
        if (t > 1e-6 && t < 1 - 1e-6) ts.push(t);
      }
      ts.sort((p, q) => p - q);
      for (let i = 0; i + 1 < ts.length; i++) {
        const a = { x: s.a.x + dx * ts[i], y: s.a.y + dy * ts[i] };
        const b = { x: s.a.x + dx * ts[i + 1], y: s.a.y + dy * ts[i + 1] };
        if (Math.hypot(b.x - a.x, b.y - a.y) > EPS) out.push({ a, b });
      }
    }
    return out;
  };
  const ptsA = loops.flat();
  const key = (p: Vec2) => `${Math.round(p.x)}:${Math.round(p.y)}`;
  const segKey = (s: Seg) => {
    const ka = key(s.a);
    const kb = key(s.b);
    return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
  };
  const As = split(A, P);
  const Bs = split(B, ptsA);
  const inA = new Set(As.map(segKey));
  const inB = new Set(Bs.map(segKey));
  const rest = [...As.filter((s) => !inB.has(segKey(s))), ...Bs.filter((s) => !inA.has(segKey(s)))];
  // 残った辺を端点でつなぐ
  const at = new Map<string, number[]>();
  rest.forEach((s, i) => {
    for (const k of [key(s.a), key(s.b)]) at.set(k, [...(at.get(k) ?? []), i]);
  });
  if ([...at.values()].some((v) => v.length % 2 === 1)) return asHole();
  const used = new Uint8Array(rest.length);
  const out: Vec2[][] = [];
  for (let i = 0; i < rest.length; i++) {
    if (used[i]) continue;
    const loop: Vec2[] = [rest[i].a];
    let cur = rest[i].b;
    used[i] = 1;
    const start = key(rest[i].a);
    let guard = rest.length + 2;
    while (key(cur) !== start && guard-- > 0) {
      loop.push(cur);
      const next = (at.get(key(cur)) ?? []).find((j) => !used[j]);
      if (next == null) break;
      used[next] = 1;
      cur = key(rest[next].a) === key(cur) ? rest[next].b : rest[next].a;
    }
    if (key(cur) !== start) return asHole();
    const clean = removeCollinear(loop, 0.5);
    if (clean.length >= 3 && Math.abs(polygonArea(clean)) > 1e4) out.push(clean);
  }
  if (!out.length) return asHole();
  const want = loopsArea(loops) - Math.abs(polygonArea(P));
  if (Math.abs(loopsArea(out) - want) > Math.max(2e4, Math.abs(want) * 0.01)) return asHole();
  return out;
}

/** 室内の引戸として読めていた窓の記号を、外の窓にする（上の階 = 腰窓、中庭のある階 = 床からの窓） */
function asCourtWindow(o: Opening, f: Floor, ground: boolean): Opening {
  if (o.kind === 'window') {
    if (!o.interior) return o;
    const { interior: _interior, ...rest } = o;
    void _interior;
    return rest;
  }
  if (o.kind !== 'sliding') return o;
  const { hingeAtStart: _h, swingSide: _s, ...rest } = o;
  void _h;
  void _s;
  if (ground) return { ...rest, kind: 'window', windowStyle: 'hakidashi', sill: 0, height: Math.max(o.height, 2000) };
  const sill = 900;
  return { ...rest, kind: 'window', windowStyle: 'koshi', sill, height: Math.max(600, Math.min(1100, f.ceilingHeight - sill - 300)) };
}

/**
 * 建物モデルを「中庭が屋根まで空に抜けた形」に直して返す。中庭が無い・直す所が無いときは、受け取ったモデルそのもの。
 * 返すモデルは受け取ったモデルを書き換えない（直した階だけ新しい Floor。壁・階段などの中身は共有）
 */
export function openCourtyards(model: BuildingModel): BuildingModel {
  const floors = model.floors;
  // 前に覚えた情報は消す。ただし、この関数が作った階（外した区画はもう無いので、もう一度は見つけられない）の覚えは残す
  for (const f of floors) if (!derived.has(f)) courtInfo.delete(f);
  if (disabled() || !floors.length) return model;
  const starts: { k: number; r: Room }[] = [];
  // 「庭」の名の屋外の区画は、どの階にあっても上は空（地下の車庫の上に載る 1 階の中庭・屋上の庭も、床はあるが上には何も張らない）
  floors.forEach((f, k) => {
    for (const r of f.rooms) if (isCourtyardRoom(r)) starts.push({ k, r });
  });
  if (!starts.length) return model;

  const edits = floors.map(() => ({ open: [] as Vec2[][], cut: [] as Vec2[][], remove: new Set<Room>(), ground: [] as Vec2[][], under: [] as Vec2[][], above: [] as SkyMark[] }));
  for (const { k, r } of starts) {
    // 下の階の中庭の真上として、もう外した区画（上の階の図面にも「中庭」と書いてある）
    if (edits[k].remove.has(r)) continue;
    const f = floors[k];
    edits[k].open.push(r.polygon);
    edits[k].ground.push(r.polygon);
    // 外形の中に残っている庭は、外形から切り取る（図面の読み取りは「庭」をその階の外形から除くので、それと同じ形にする）。
    // 方眼で用途を「中庭」に変えた区画は外形に残ったままで、そのままだと、上の階が載らない所として庭の上にその階の屋根が掛かる。
    // 下に階がある庭（2 階の中庭・地下の上の中庭）も、床は区画の形でデッキとして張る（外形から外しても床は無くならない）
    const c = interiorPoint(r.polygon);
    if (insideLoops(c, f.outline)) edits[k].cut.push(r.polygon);
    // 下に階がある庭: 下の階の屋根は、庭の床の下には掛けない（読み取りは「庭」をその階の外形から除くので、
    // 真上の区画を外したとたんに「上の階が載らない所」になり、下の階の屋根が庭の床の上に出て、掃き出し窓の足元を隠す）
    for (let j = 0; j < k; j++) if (insideLoops(c, floors[j].outline)) edits[j].under.push(r.polygon);
    // 上へ: 柱（中庭の形）のうち、まだ空に抜けている範囲
    let col = polygonToRects([r.polygon]);
    const full = areaOf(col);
    for (let j = k + 1; j < floors.length && col.length; j++) {
      const fj = floors[j];
      const cands = fj.rooms
        .filter((q) => !edits[j].remove.has(q) && q.polygon.length >= 3)
        .map((q) => ({ q, qr: polygonToRects([q.polygon]) }))
        .filter((x) => overlapArea(x.qr, col) > 2e5);
      // 柱のうち、部屋（室名がある区画）が載る所は、屋根のある庭
      const free = rectsMinus(col, cands.filter((x) => !aboveKind(x.q)).flatMap((x) => x.qr));
      for (const { q, qr } of cands) {
        if (!isOpenAbove(fj, q, qr, free)) continue;
        edits[j].remove.add(q);
        edits[j].open.push(q.polygon);
        edits[j].above.push({ polygon: q.polygon, label: q.type === 'void' ? '吹抜（屋根なし）' : SKY_LABEL });
        if (insideLoops(interiorPoint(q.polygon), fj.outline)) edits[j].cut.push(q.polygon);
      }
      // この階で空に抜けた範囲 = 柱 −（切り取ったあとの外形）
      const outline = edits[j].cut.reduce((ls, p) => subtractPolygon(ls, p), fj.outline);
      col = rectsMinus(col, outline.length ? polygonToRects(outline) : []).filter((x) => Math.min(x.maxX - x.minX, x.maxY - x.minY) >= 300);
      if (areaOf(col) < Math.max(1e6, full * 0.1)) break;
    }
  }

  let changed = false;
  const out = floors.map((f, k) => {
    const e = edits[k];
    const kept = derived.has(f) ? (courtInfo.get(f)?.regions ?? []) : [];
    const keptAbove = derived.has(f) ? (courtInfo.get(f)?.above ?? []) : [];
    if (!e.open.length) {
      if (e.under.length || kept.length) courtInfo.set(f, { regions: kept, upperWalls: floors[k + 1]?.walls ?? [], storeyMm: floors[k + 1] ? floors[k + 1].elevation - f.elevation : 0, under: e.under, above: keptAbove });
      return f;
    }
    let nf = f;
    const facing = new Map<Opening, boolean>();
    for (const p of e.open) for (const { o } of openingsFacing(f, p)) facing.set(o, facing.get(o) || e.ground.includes(p));
    const openings = f.openings.map((o) => (facing.has(o) ? asCourtWindow(o, f, facing.get(o)!) : o));
    const opChanged = openings.some((o, i) => o !== f.openings[i]);
    if (e.cut.length || e.remove.size || opChanged) {
      nf = {
        ...f,
        rooms: e.remove.size ? f.rooms.filter((q) => !e.remove.has(q)) : f.rooms,
        outline: e.cut.reduce((ls, p) => subtractPolygon(ls, p), f.outline),
        openings: opChanged ? openings : f.openings,
      };
      changed = true;
      derived.add(nf);
    }
    const next = floors[k + 1];
    courtInfo.set(nf, { regions: [...e.open, ...kept.filter((p) => !e.open.includes(p))], upperWalls: next?.walls ?? [], storeyMm: next ? next.elevation - f.elevation : 0, under: e.under, above: [...e.above, ...keptAbove] });
    return nf;
  });
  return changed ? { ...model, floors: out } : model;
}

/** 壁 w（の区間 [s0, s1]）の真上に、上の階の壁が半分以上続いているか */
function wallContinuesUp(w: Wall, s0: number, s1: number, upper: Wall[]): boolean {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  let n = 0;
  let hit = 0;
  for (let s = s0 + 50; s < s1; s += 100) {
    n++;
    const p = { x: w.a.x + ux * s, y: w.a.y + uy * s };
    if (upper.some((u) => distPointSegment(p, u.a, u.b) <= 200 && Math.abs(((u.b.x - u.a.x) * ux + (u.b.y - u.a.y) * uy) / (Math.hypot(u.b.x - u.a.x, u.b.y - u.a.y) || 1)) > 0.9)) hit++;
  }
  return n > 0 && hit / n >= 0.5;
}

/**
 * 1 本の壁を、空に開いた範囲（中庭・その真上）に面する区間で分ける。面する区間は外壁として立てる:
 *  - 反対側が室内の部屋: 外壁（外向き = 中庭の側）。床の上から軒まで、外壁の仕上げ
 *  - 反対側も屋外（中庭を外から囲う目隠しの壁）: 外壁にし、上の階にも同じ位置に壁が続くなら階の高さまで立てる
 *    （続かない 1 階の囲いは、今までどおり腰の高さ）
 * 分けた区間は元の壁と同じ id（開口は中心のある区間に入れ、位置をその区間の始点からに直す）。窓・戸の途中では切らない。
 * 空に開いた範囲の無い階では、受け取った壁と開口をそのまま返す
 */
export function splitWallAtCourt(f: Floor, w: Wall, ops: Opening[]): { w: Wall; ops: Opening[] }[] {
  const whole = [{ w, ops }];
  const info = courtInfo.get(f);
  if (!info?.regions.length || w.arc) return whole;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (L < 100) return whole;
  const ux = (w.b.x - w.a.x) / L;
  const uy = (w.b.y - w.a.y) / L;
  const nx = -uy;
  const ny = ux;
  const off = w.thickness / 2 + 80;
  const inRegion = (x: number, y: number) => info.regions.some((p) => pointInPolygon({ x, y }, p));
  /** 0 = 面していない／1・-1 = その側が空に開いた範囲／2 = 両側とも */
  const stateAt = (s: number): number => {
    const x = w.a.x + ux * s;
    const y = w.a.y + uy * s;
    const p = inRegion(x + nx * off, y + ny * off);
    const m = inRegion(x - nx * off, y - ny * off);
    return p && m ? 2 : p ? 1 : m ? -1 : 0;
  };
  const step = 50;
  const runs: { a: number; b: number; st: number }[] = [];
  for (let s = step / 2; s < L; s += step) {
    const st = stateAt(s);
    const a = s - step / 2;
    const b = Math.min(L, s + step / 2);
    const last = runs[runs.length - 1];
    if (last && last.st === st) last.b = b;
    else runs.push({ a, b, st });
  }
  if (runs.length) runs[runs.length - 1].b = L;
  // 壁の厚みほどの短い区間（角の所で判定がずれる）は隣に吸収
  const merged: { a: number; b: number; st: number }[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && (r.b - r.a < 200 || last.b - last.a < 200)) {
      if (last.b - last.a < 200 && r.b - r.a >= 200) last.st = r.st;
      last.b = r.b;
    } else if (last && last.st === r.st) last.b = r.b;
    else merged.push({ ...r });
  }
  if (!merged.some((r) => r.st === 1 || r.st === -1)) {
    // 中庭に面さない区間だけの壁: 囲いの壁の端（先に別の決まりで区間に分かれた、同じ壁の続き）なら、囲いと一緒に階の高さまで立てる。
    // 端のすぐ先が中庭に面していて、この区間の両側が屋外で、上の階に壁が続くときだけ
    if (w.topMm != null || info.storeyMm <= 0) return whole;
    const indoorAt = (s: number, side: number) => {
      const r = roomAt(f.rooms, { x: w.a.x + ux * s + nx * side * (off + 170), y: w.a.y + uy * s + ny * side * (off + 170) });
      return !!r && !OUTDOOR_TYPES.includes(r.type);
    };
    const beyond = [-150, L + 150].some((s) => {
      const st = stateAt(s);
      return (st === 1 || st === -1) && !indoorAt(s, -st);
    });
    if (!beyond || indoorAt(L / 2, 1) || indoorAt(L / 2, -1) || !wallContinuesUp(w, 0, L, info.upperWalls)) return whole;
    return [{ w: { ...w, topMm: info.storeyMm }, ops }];
  }
  // 窓・戸の途中で切らない（境を開口の端へ寄せる）
  for (let i = 1; i < merged.length; i++) {
    const s = merged[i].a;
    const o = ops.find((x) => x.t0 < s - 1 && x.t1 > s + 1);
    if (o) {
      const to = s - o.t0 < o.t1 - s ? o.t0 : o.t1;
      merged[i - 1].b = to;
      merged[i].a = to;
    }
  }
  const pieces = merged.filter((r) => r.b - r.a > 20);
  // 区間ごとの直し（外壁にする・外向き・天端）。壁の全長が同じ向きで面していて直す所も無ければ、そのまま返す。
  // 面する区間と面さない区間が混ざる壁は、直す所が無くても分ける（面の仕上げは区間の中央の部屋で決まるので、
  // 分けないと、室内の長い壁の続きである中庭の側の面まで室内の仕上げになる）
  const patches = pieces.map((r): Partial<Wall> => {
    if (r.st !== 1 && r.st !== -1) return {};
    const mid = (r.a + r.b) / 2;
    const other = roomAt(f.rooms, { x: w.a.x + ux * mid - nx * r.st * (off + 170), y: w.a.y + uy * mid - ny * r.st * (off + 170) });
    if (other && !OUTDOOR_TYPES.includes(other.type)) return !w.exterior || w.outsideSign !== r.st ? { exterior: true, outsideSign: r.st as 1 | -1 } : {};
    // 中庭を外から囲う壁: 上の階にも続く囲いは、階の高さまで（1 階だけ腰の高さにしない）
    const p: Partial<Wall> = w.exterior ? {} : { exterior: true, outsideSign: -r.st as 1 | -1 };
    if (w.topMm == null && info.storeyMm > 0 && wallContinuesUp(w, r.a, r.b, info.upperWalls)) p.topMm = info.storeyMm;
    return p;
  });
  // 囲いの壁を階の高さまで立てるときは、同じ壁の「中庭に面さない端の区間」も一緒に立てる（囲いの壁 1 本として決める）。
  // 端だけ腰の高さのままだと、上の階の壁の下に縦のすき間があく。端の両側が屋外で、上の階に壁が続く区間だけ
  if (patches.some((p) => p.topMm != null)) {
    const indoor = (r: Room | undefined) => !!r && !OUTDOOR_TYPES.includes(r.type);
    pieces.forEach((r, i) => {
      if (patches[i].topMm != null || w.topMm != null) return;
      const mid = (r.a + r.b) / 2;
      const x = w.a.x + ux * mid;
      const y = w.a.y + uy * mid;
      if (indoor(roomAt(f.rooms, { x: x + nx * (off + 170), y: y + ny * (off + 170) })) || indoor(roomAt(f.rooms, { x: x - nx * (off + 170), y: y - ny * (off + 170) }))) return;
      if (wallContinuesUp(w, r.a, r.b, info.upperWalls)) patches[i] = { ...patches[i], topMm: info.storeyMm };
    });
  }
  if (pieces.length <= 1 && patches.every((p) => !Object.keys(p).length)) return whole;
  if (pieces.length === 1) return [{ w: { ...w, ...patches[0] }, ops }];
  return pieces.map((r, i) => ({
    w: { ...w, ...patches[i], a: { x: w.a.x + ux * r.a, y: w.a.y + uy * r.a }, b: { x: w.a.x + ux * r.b, y: w.a.y + uy * r.b }, joinedA: r.a > 0 ? true : w.joinedA, joinedB: r.b < L ? true : w.joinedB },
    ops: ops.filter((o) => (o.t0 + o.t1) / 2 >= r.a && (o.t0 + o.t1) / 2 < r.b).map((o) => ({ ...o, t0: Math.max(0, o.t0 - r.a), t1: Math.min(r.b - r.a, o.t1 - r.a) })),
  }));
}
