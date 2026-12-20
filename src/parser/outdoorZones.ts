/**
 * 屋外の区画（バルコニー・中庭・ポーチ）の読み分け
 *
 * 1. バルコニーの縁: 提案図では、手すりを細い二重線（塗りなし）で、建物の壁（袖壁・目隠しの壁）を壁の太さの塗りで描き分ける。
 *    壁の読み取りは「2 本の線の間」を壁に、「壁と壁の間の線」を窓にするので、手すりの線が外壁と窓になることがある。
 *    バルコニーの外まわり（片側がバルコニー・反対側が屋外）では:
 *      - 窓は無い（バルコニーの外に面した窓はあり得ない）→ その区間は手すり
 *      - 塗りの無い区間は手すり（'rail'）
 *      - 同じバルコニーに細い線の手すりがあるなら、壁の太さの塗りで描かれた区間は天井までの壁（'wall'）
 *    細い線の手すりが 1 か所も無いバルコニー（全周が壁の太さ）は、図面からは腰壁か壁か分からないので、印を付けない
 *    （3D は今までどおり、両側が屋外の辺を手すり壁 1.1m にする）。
 * 2. バルコニーと部屋の境に壁も窓も描かれていない所（床の色だけで分けてある図面）: findBalconyGaps
 * 3. 木の記号だけがある室名の無い区画は屋外の庭（坪庭・中庭）: looksLikeTreeCourt。
 *    庭を囲う塀が上の階にも描かれていれば 2 層分の目隠しの壁: markCourtWallsContinuingUp
 * 4. 戸の面していない推定のポーチは、ただの屋外（入隅）: doorlessInferredPorches
 *
 * どれも図面に描かれた根拠があるときだけ形を変え、読み替えた所は呼び出し側（assemble.ts）で「要確認」に出す
 */
import { OUTDOOR_TYPES, type RoomType, type Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';

/** この処理が見る壁の形（assemble.ts の作業用の壁） */
export interface ZoneWall {
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  d: number;
  /** 軸上の区間（a が t0） */
  t0: number;
  t1: number;
  openings: { t0: number; t1: number; kind: string }[];
  joinedA: boolean;
  joinedB: boolean;
  balconyEdge?: 'rail' | 'wall';
}

export interface ZoneRoom {
  id: string;
  name: string;
  type: string;
}

export interface BalconyEdgeContext<W extends ZoneWall> {
  /** その点の部屋（屋外の区画も部屋として返る。部屋でなければ null） */
  roomAt: (p: Vec2) => ZoneRoom | null;
  /** その点は建物の外か（部屋でも壁でもない） */
  isOutside: (p: Vec2) => boolean;
  /** 塗りの輪郭の線（白い塗りは含まない）。同じ色の線が壁の両面にある区間を「塗りの壁」とみなす */
  fillSegs: { a: Vec2; b: Vec2; color?: string }[];
  /** 細い線から補った手すりの壁か（balconyRails.ts） */
  isRailWall: (w: W) => boolean;
  /** 升目の細かさ (mm)。壁の脇を見る距離に使う */
  res: number;
}

export interface BalconyEdgeResult {
  /** 手すりにした区間の長さの合計 (mm) */
  railMm: number;
  /** 天井までの壁とした区間の長さの合計 (mm) */
  wallMm: number;
  /** 手すりの所から外した窓の数 */
  windowsDropped: number;
  /** バルコニー（部屋の id）ごとの内訳 */
  byRoom: Map<string, { name: string; railMm: number; wallMm: number; windows: number }>;
}

type Kind = 'none' | 'rail' | 'solid' | 'unknown';

const STEP = 50;

/** 中庭ではない、床のあるバルコニーか */
export function isRailedBalcony(r: ZoneRoom | null): r is ZoneRoom {
  return !!r && r.type === 'balcony' && !/庭|COURT/i.test(r.name);
}

/**
 * バルコニーの外まわりの壁を、手すり（細い線）と壁（塗り）に分ける。walls を書き換える
 * （区間ごとに壁を切り、切り出した分は配列の末尾に足す。手すりの区間の窓は外す）
 */
export function refineBalconyEdges<W extends ZoneWall>(walls: W[], ctx: BalconyEdgeContext<W>): BalconyEdgeResult {
  const result: BalconyEdgeResult = { railMm: 0, wallMm: 0, windowsDropped: 0, byRoom: new Map() };
  const count = walls.length;
  /** 壁ごとの区間 */
  const plans: { w: W; runs: { a: number; b: number; kind: Kind; room: ZoneRoom | null }[] }[] = [];
  let filledMm = 0;
  let totalMm = 0;
  for (let wi = 0; wi < count; wi++) {
    const w = walls[wi];
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 300) continue;
    const cover = fillCover(w, L, ctx.fillSegs);
    const covered = (s: number) => cover.some(([a, b]) => s >= a - 30 && s <= b + 30);
    const off = w.d / 2 + ctx.res * 3;
    const rail = ctx.isRailWall(w);
    const runs: { a: number; b: number; kind: Kind; room: ZoneRoom | null }[] = [];
    let any = false;
    for (let s = STEP / 2; s < L; s += STEP) {
      const p = { x: w.a.x + w.u.x * s, y: w.a.y + w.u.y * s };
      const pp = { x: p.x + w.n.x * off, y: p.y + w.n.y * off };
      const pm = { x: p.x - w.n.x * off, y: p.y - w.n.y * off };
      const rp = ctx.roomAt(pp);
      const rm = ctx.roomAt(pm);
      const room = isRailedBalcony(rp) && !rm && ctx.isOutside(pm) ? rp : isRailedBalcony(rm) && !rp && ctx.isOutside(pp) ? rm : null;
      const fill = covered(s);
      if (!rail) {
        totalMm += STEP;
        if (fill) filledMm += STEP;
      }
      let kind: Kind = 'none';
      if (room) {
        any = true;
        const t = w.t0 + s;
        if (rail || w.openings.some((op) => op.kind === 'window' && t >= op.t0 && t <= op.t1)) kind = 'rail';
        else kind = fill ? 'solid' : 'unknown';
      }
      const a = s - STEP / 2;
      const b = Math.min(L, s + STEP / 2);
      const last = runs[runs.length - 1];
      if (last && last.kind === kind && last.room === room) last.b = b;
      else runs.push({ a, b, kind, room });
    }
    if (any) plans.push({ w, runs });
  }
  if (!plans.length) return result;
  // 壁を塗りで描く図面か（壁の長さの半分以上に塗りがある）。そうなら、塗りの無い区間は細い線だけ = 手すり
  const drawsFills = totalMm > 0 && filledMm / totalMm >= 0.5;
  if (drawsFills) for (const pl of plans) for (const r of pl.runs) if (r.kind === 'unknown') r.kind = 'rail';
  for (const pl of plans) pl.runs = mergeRuns(pl.runs);
  // 細い線の手すりがあるバルコニーだけ、塗りの区間を「壁」とする
  const railOf = new Map<string, number>();
  for (const pl of plans) for (const r of pl.runs) if (r.kind === 'rail' && r.room) railOf.set(r.room.id, (railOf.get(r.room.id) ?? 0) + (r.b - r.a));
  const hasRail = (room: ZoneRoom | null) => !!room && (railOf.get(room.id) ?? 0) >= 400;
  const stat = (room: ZoneRoom) => {
    let st = result.byRoom.get(room.id);
    if (!st) {
      st = { name: room.name, railMm: 0, wallMm: 0, windows: 0 };
      result.byRoom.set(room.id, st);
    }
    return st;
  };
  for (const { w, runs } of plans) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    // 区間ごとの印: 手すり・壁・そのまま
    const marks = runs.map((r) => ({ a: r.a, b: r.b, room: r.room, edge: r.kind === 'rail' && hasRail(r.room) ? ('rail' as const) : r.kind === 'solid' && hasRail(r.room) ? ('wall' as const) : undefined }));
    // 同じ印の隣どうしをまとめる
    const segs: typeof marks = [];
    for (const m of marks) {
      const last = segs[segs.length - 1];
      if (last && last.edge === m.edge) last.b = m.b;
      else segs.push({ ...m });
    }
    if (segs.every((sg) => !sg.edge)) continue;
    // 手すりにする窓は区間の中に収める。窓以外の開口（戸・通り口）の途中では切らない
    for (let i = 1; i < segs.length; i++) {
      const cut = segs[i].a;
      const t = w.t0 + cut;
      const op = w.openings.find((o) => o.t0 < t - 1 && o.t1 > t + 1);
      if (!op) continue;
      const railSide = segs[i - 1].edge === 'rail' ? -1 : segs[i].edge === 'rail' ? 1 : 0;
      // 窓: 手すりの側へ含める。ほかの開口: 近い端へ寄せる
      const to = op.kind === 'window' && railSide !== 0 ? (railSide < 0 ? op.t1 : op.t0) : t - op.t0 < op.t1 - t ? op.t0 : op.t1;
      const s = Math.max(0, Math.min(L, to - w.t0));
      segs[i - 1].b = s;
      segs[i].a = s;
    }
    const pieces = segs.filter((sg) => sg.b - sg.a > 20);
    if (!pieces.length) continue;
    const ops = w.openings;
    const made: W[] = pieces.map((sg, i) => {
      const first = i === 0;
      const lastPiece = i === pieces.length - 1;
      const a = first ? w.a : { x: w.a.x + w.u.x * sg.a, y: w.a.y + w.u.y * sg.a };
      const b = lastPiece ? w.b : { x: w.a.x + w.u.x * sg.b, y: w.a.y + w.u.y * sg.b };
      const lo = w.t0 + (first ? -Infinity : sg.a);
      const hi = w.t0 + (lastPiece ? Infinity : sg.b);
      let mine = ops.filter((o) => (o.t0 + o.t1) / 2 >= lo && (o.t0 + o.t1) / 2 < hi);
      if (sg.edge === 'rail') {
        const windows = mine.filter((o) => o.kind === 'window');
        if (windows.length) {
          result.windowsDropped += windows.length;
          if (sg.room) stat(sg.room).windows += windows.length;
          mine = mine.filter((o) => o.kind !== 'window');
        }
      }
      if (sg.edge && sg.room) {
        const st = stat(sg.room);
        if (sg.edge === 'rail') {
          st.railMm += sg.b - sg.a;
          result.railMm += sg.b - sg.a;
        } else {
          st.wallMm += sg.b - sg.a;
          result.wallMm += sg.b - sg.a;
        }
      }
      const piece: W = { ...w, a, b, t0: first ? w.t0 : w.t0 + sg.a, t1: lastPiece ? w.t1 : w.t0 + sg.b, openings: mine, joinedA: first ? w.joinedA : true, joinedB: lastPiece ? w.joinedB : true };
      if (sg.edge) piece.balconyEdge = sg.edge;
      else delete piece.balconyEdge;
      return piece;
    });
    // 1 つ目は元の壁の位置に（壁の番号を変えない）。残りは末尾へ
    Object.assign(w, made[0]);
    if (!made[0].balconyEdge) delete w.balconyEdge;
    for (let i = 1; i < made.length; i++) walls.push(made[i]);
  }
  return result;
}

/** 150mm 未満の区間は隣に吸収する（壁厚・柱の印の分だけ判定がずれる所） */
function mergeRuns<R extends { a: number; b: number; kind: Kind; room: ZoneRoom | null }>(runs: R[]): R[] {
  const out: R[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && last.kind === r.kind && last.room === r.room) last.b = r.b;
    else if (last && r.b - r.a < 150) last.b = r.b;
    else if (last && last.b - last.a < 150) {
      last.kind = r.kind;
      last.room = r.room;
      last.b = r.b;
      const prev = out[out.length - 2];
      if (prev && prev.kind === last.kind && prev.room === last.room) {
        prev.b = last.b;
        out.pop();
      }
    } else out.push({ ...r });
  }
  return out;
}

/**
 * 壁 w が塗りで描かれている区間（a からの距離）: 同じ色の塗りの輪郭が、壁の両面（芯の両側・厚みの半分 + 30mm 以内）に平行に通っている所。
 * 片面だけの線は、部屋の床の塗りの縁（バルコニーの床の色が手すりの内側の線まで塗ってある）なので数えない
 */
function fillCover(w: ZoneWall, L: number, fillSegs: { a: Vec2; b: Vec2; color?: string }[]): [number, number][] {
  const lim = w.d / 2 + 30;
  const minX = Math.min(w.a.x, w.b.x) - lim;
  const maxX = Math.max(w.a.x, w.b.x) + lim;
  const minY = Math.min(w.a.y, w.b.y) - lim;
  const maxY = Math.max(w.a.y, w.b.y) + lim;
  const sides = new Map<string, { plus: [number, number][]; minus: [number, number][] }>();
  for (const sg of fillSegs) {
    if (Math.max(sg.a.x, sg.b.x) < minX || Math.min(sg.a.x, sg.b.x) > maxX || Math.max(sg.a.y, sg.b.y) < minY || Math.min(sg.a.y, sg.b.y) > maxY) continue;
    const len = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
    if (len < 40) continue;
    if (Math.abs((sg.b.x - sg.a.x) * w.u.y - (sg.b.y - sg.a.y) * w.u.x) / len > 0.05) continue;
    const oa = (sg.a.x - w.a.x) * w.n.x + (sg.a.y - w.a.y) * w.n.y;
    const ob = (sg.b.x - w.a.x) * w.n.x + (sg.b.y - w.a.y) * w.n.y;
    const o = (oa + ob) / 2;
    if (Math.abs(oa) > lim || Math.abs(ob) > lim || Math.abs(o) < 8) continue;
    const ta = (sg.a.x - w.a.x) * w.u.x + (sg.a.y - w.a.y) * w.u.y;
    const tb = (sg.b.x - w.a.x) * w.u.x + (sg.b.y - w.a.y) * w.u.y;
    const s0 = Math.max(0, Math.min(ta, tb));
    const s1 = Math.min(L, Math.max(ta, tb));
    if (s1 <= s0) continue;
    const key = sg.color ?? '';
    let e = sides.get(key);
    if (!e) {
      e = { plus: [], minus: [] };
      sides.set(key, e);
    }
    (o > 0 ? e.plus : e.minus).push([s0, s1]);
  }
  const union = (iv: [number, number][]): [number, number][] => {
    iv.sort((p, q) => p[0] - q[0]);
    const out: [number, number][] = [];
    for (const v of iv) {
      const last = out[out.length - 1];
      if (last && v[0] <= last[1] + 20) last[1] = Math.max(last[1], v[1]);
      else out.push([v[0], v[1]]);
    }
    return out;
  };
  const both: [number, number][] = [];
  for (const e of sides.values()) {
    const p = union(e.plus);
    const m = union(e.minus);
    for (const a of p)
      for (const b of m) {
        const s0 = Math.max(a[0], b[0]);
        const s1 = Math.min(a[1], b[1]);
        if (s1 > s0) both.push([s0, s1]);
      }
  }
  return union(both);
}

export interface BalconyGap {
  /** バルコニーの名前と、隣の室内の部屋の名前 */
  balcony: string;
  room: string;
  a: Vec2;
  b: Vec2;
  /** 掃き出し窓を補った区間（a からの距離）。補わなければ null */
  window: [number, number] | null;
}

/** 室内ではない区画（屋外・吹抜） */
const INDOOR_SKIP = new Set<string>(['void', ...(OUTDOOR_TYPES as readonly RoomType[])]);

/**
 * バルコニーと室内の部屋の境に、壁も窓も描かれていない所を探す（床の色の塗り分けだけで区画が分かれている図面）。
 * 屋外の床と室内の間に壁が無いことは無いので、境に外壁を補う。そのバルコニーへ出る窓・戸がほかに 1 つも無ければ、掃き出し窓も補う
 * （出入口の無いバルコニーは無い）。図面に描かれていない所なので、呼び出し側で「要確認」に出す
 */
export function findBalconyGaps(
  rooms: (ZoneRoom & { polygon: Vec2[] })[],
  walls: ZoneWall[],
  roomAt: (p: Vec2) => ZoneRoom | null,
): BalconyGap[] {
  const out: BalconyGap[] = [];
  const nearWall = (p: Vec2) =>
    walls.some((w) => {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) return false;
      const t = (p.x - w.a.x) * w.u.x + (p.y - w.a.y) * w.u.y;
      const o = Math.abs((p.x - w.a.x) * w.n.x + (p.y - w.a.y) * w.n.y);
      return t >= -w.d / 2 - 60 && t <= L + w.d / 2 + 60 && o <= w.d / 2 + 90;
    });
  const indoor = (r: ZoneRoom | null): r is ZoneRoom => !!r && !INDOOR_SKIP.has(r.type);
  for (const bal of rooms) {
    if (!isRailedBalcony(bal) || bal.polygon.length < 3) continue;
    const gaps: { other: ZoneRoom; a: Vec2; b: Vec2 }[] = [];
    for (let i = 0; i < bal.polygon.length; i++) {
      const a = bal.polygon[i];
      const b = bal.polygon[(i + 1) % bal.polygon.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 600) continue;
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      let run: { other: ZoneRoom; s0: number; s1: number } | null = null;
      const flush = () => {
        if (run && run.s1 - run.s0 >= 600) gaps.push({ other: run.other, a: { x: a.x + u.x * run.s0, y: a.y + u.y * run.s0 }, b: { x: a.x + u.x * run.s1, y: a.y + u.y * run.s1 } });
        run = null;
      };
      for (let s = STEP / 2; s < L; s += STEP) {
        const p = { x: a.x + u.x * s, y: a.y + u.y * s };
        const rp = roomAt({ x: p.x + n.x * 160, y: p.y + n.y * 160 });
        const rm = roomAt({ x: p.x - n.x * 160, y: p.y - n.y * 160 });
        const other = rp?.id === bal.id && indoor(rm) ? rm : rm?.id === bal.id && indoor(rp) ? rp : null;
        if (other && !nearWall(p)) {
          if (run && run.other.id === other.id) run.s1 = s + STEP / 2;
          else {
            flush();
            run = { other, s0: s - STEP / 2, s1: s + STEP / 2 };
          }
        } else flush();
      }
      flush();
    }
    if (!gaps.length) continue;
    // このバルコニーへ出る窓・戸がほかにあるか: 片側がこのバルコニー・反対側が室内の開口
    const hasAccess = walls.some((w) =>
      w.openings.some((op) => {
        const t = (op.t0 + op.t1) / 2 - w.t0;
        const p = { x: w.a.x + w.u.x * t, y: w.a.y + w.u.y * t };
        const rp = roomAt({ x: p.x + w.n.x * (w.d / 2 + 160), y: p.y + w.n.y * (w.d / 2 + 160) });
        const rm = roomAt({ x: p.x - w.n.x * (w.d / 2 + 160), y: p.y - w.n.y * (w.d / 2 + 160) });
        return (rp?.id === bal.id && indoor(rm)) || (rm?.id === bal.id && indoor(rp));
      }),
    );
    // 窓は、いちばん長い境に 1 つだけ
    const longest = gaps.reduce((p, q) => (Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) > Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) ? q : p));
    for (const g of gaps) {
      const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
      let window: [number, number] | null = null;
      if (!hasAccess && g === longest && L >= 1300) {
        const wd = Math.min(1650, L - 500);
        window = [(L - wd) / 2, (L + wd) / 2];
      }
      out.push({ balcony: bal.name, room: g.other.name, a: g.a, b: g.b, window });
    }
  }
  return out;
}

/**
 * 木の記号だけがある、室名の無い区画は屋外の庭（坪庭・中庭）か。
 * 図面の根拠: (1) 室名も帖数も無い (2) 植栽の記号（樹冠の円 600mm 以上）が中にある (3) 家具・設備の記号が無い
 * (4) 開き戸・建具なしの通り口が 1 つも面していない（窓と壁だけに囲まれている。人が通る部屋ではない）。
 * 室内の観葉植物（ホール・居室の小さな鉢）と取り違えないよう、4 つともそろったときだけ庭にする
 */
export function looksLikeTreeCourt(
  poly: Vec2[],
  areaM2: number,
  symbols: { kind: string; x: number; y: number; w: number; h: number }[],
  walls: ZoneWall[],
): boolean {
  if (poly.length < 3 || areaM2 < 1.5 || areaM2 > 40) return false;
  const inside = symbols.filter((s) => pointInPolygon({ x: s.x, y: s.y }, poly));
  if (!inside.some((s) => s.kind === 'plant' && Math.max(s.w, s.h) >= 600)) return false;
  if (inside.some((s) => s.kind !== 'plant')) return false;
  for (const w of walls)
    for (const op of w.openings) {
      if (op.kind !== 'door' && op.kind !== 'open') continue;
      const t = (op.t0 + op.t1) / 2 - w.t0;
      const p = { x: w.a.x + w.u.x * t, y: w.a.y + w.u.y * t };
      const lim = w.d / 2 + 200;
      for (let i = 0; i < poly.length; i++) if (distPointSegment(p, poly[i], poly[(i + 1) % poly.length]) <= lim) return false;
    }
  return true;
}

/**
 * 庭（坪庭・中庭）を囲う塀のうち、上の階の同じ位置にも壁が描かれているものに印（balconyEdge = 'wall'）を付ける。
 * 上下階とも壁の太さで描かれた囲いは、2 層分の目隠しの壁。印が無いと 1 階は低い塀になり、上の階の壁だけが宙に浮く。
 * 対象は「両側とも屋外で、片側が庭」の壁だけ（庭と部屋の間の外壁は、もともと階の高さまである）
 */
export function markCourtWallsContinuingUp(
  walls: { a: Vec2; b: Vec2; thickness: number; balconyEdge?: 'rail' | 'wall' }[],
  rooms: { polygon: Vec2[] }[],
  courts: { polygon: Vec2[] }[],
  upperWalls: { a: Vec2; b: Vec2 }[],
): number {
  let n = 0;
  const roomAt = (p: Vec2) => rooms.find((r) => pointInPolygon(p, r.polygon)) ?? null;
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 200 || w.balconyEdge) continue;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const off = w.thickness / 2 + 80;
    const m = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
    const rp = roomAt({ x: m.x - uy * off, y: m.y + ux * off });
    const rm = roomAt({ x: m.x + uy * off, y: m.y - ux * off });
    const isCourt = (r: { polygon: Vec2[] } | null) => !!r && courts.includes(r);
    if (!(isCourt(rp) || isCourt(rm)) || (rp && !isCourt(rp)) || (rm && !isCourt(rm))) continue;
    // 上の階の同じ線の上にある壁が、この壁の長さの 6 割以上を覆っているか
    const spans: [number, number][] = [];
    for (const q of upperWalls) {
      const ql = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y);
      if (ql < 100) continue;
      if (Math.abs(((q.b.x - q.a.x) * uy - (q.b.y - q.a.y) * ux) / ql) > 0.05) continue;
      const da = (q.a.x - w.a.x) * -uy + (q.a.y - w.a.y) * ux;
      const db = (q.b.x - w.a.x) * -uy + (q.b.y - w.a.y) * ux;
      if (Math.abs(da) > 200 || Math.abs(db) > 200) continue;
      const ta = (q.a.x - w.a.x) * ux + (q.a.y - w.a.y) * uy;
      const tb = (q.b.x - w.a.x) * ux + (q.b.y - w.a.y) * uy;
      const s0 = Math.max(0, Math.min(ta, tb));
      const s1 = Math.min(L, Math.max(ta, tb));
      if (s1 > s0) spans.push([s0, s1]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    let covered = 0;
    let end = 0;
    for (const [s0, s1] of spans) {
      if (s1 <= end) continue;
      covered += s1 - Math.max(s0, end);
      end = s1;
    }
    if (covered >= L * 0.6) {
      w.balconyEdge = 'wall';
      n++;
    }
  }
  return n;
}

/**
 * 推定のポーチ（室名が無く、面積表との照合で屋外と分かった区画）のうち、戸が 1 つも面していないものの番号を返す。
 * ポーチは戸の前の場所。戸も通り口も面していない屋外の区画は、建物の入隅（ただの外）なので、ポーチの床（タイルの土間）を作らない。
 * 窓だけが面している所も同じ（窓の外は庭）
 */
export function doorlessInferredPorches(
  rooms: { name: string; type: string; inferred?: boolean; polygon: Vec2[] }[],
  walls: { id: string; a: Vec2; b: Vec2; thickness: number }[],
  openings: { wallId: string; kind: string; t0: number; t1: number }[],
): number[] {
  const out: number[] = [];
  const wallOf = new Map(walls.map((w) => [w.id, w]));
  rooms.forEach((r, idx) => {
    if (!r.inferred || r.type !== 'porch' || r.polygon.length < 3) return;
    const faces = openings.some((op) => {
      if (op.kind === 'window') return false;
      const w = wallOf.get(op.wallId);
      if (!w) return false;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 1) return false;
      const t = (op.t0 + op.t1) / 2;
      const p = { x: w.a.x + ((w.b.x - w.a.x) / L) * t, y: w.a.y + ((w.b.y - w.a.y) / L) * t };
      if (pointInPolygon(p, r.polygon)) return true;
      const lim = w.thickness / 2 + 250;
      for (let i = 0; i < r.polygon.length; i++) if (distPointSegment(p, r.polygon[i], r.polygon[(i + 1) % r.polygon.length]) <= lim) return true;
      return false;
    });
    if (!faces) out.push(idx);
  });
  return out;
}
