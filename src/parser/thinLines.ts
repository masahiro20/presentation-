/**
 * 細い線の読み分け: 壁の色で塗られていない細い 2 本線（上がり框・見切り・手すり・腰壁）を、天井までの壁にしない。
 *
 * 壁を色で塗る図面（カラー・グレーの平面図）は、床から 1m ほどの高さで切った図で、切られた壁（天井までの壁）は壁の色で塗る。
 * 切られない物 — 上がり框・床の見切り・段差の線、吹抜や階段の手すり・腰壁 — は、塗らずに細い線 1〜2 本で描く。
 * この 2 本線の間隔が壁厚と同じで、端が柱の塗りに届いていると、線の組が「壁」に読めてしまう
 * （玄関とホールの間の框が厚 130 の壁になり、玄関が壁に囲まれた箱になる）。
 *
 * 見分ける決まり（図面の描き方と、両側の部屋から決める）:
 *   - 壁の色の塗りが通っている所 = 切られた壁（cut）。そのまま天井までの壁（吹抜の縁でも 3D は手すりに置き換えない）
 *   - 塗りの無い 2 本線で、
 *     (a) 片側が土間（玄関・土間収納）、もう片側が別の部屋 → 上がり框・土間の見切り（step）。壁を外す
 *         （部屋分けは壁のあるうちに済んでいるので、玄関とホールは別の部屋のまま。床の段差は 3D が部屋の境に付ける）
 *     (b) 片側にだけ土間のタイルの目地がある → 同じく框（室名が土間でなくても、目地の止まる線は框）
 *     (c) 片側が吹抜 → 壁を切り分けて「細い線」の印（thin）だけ付ける。3D が仕様の「吹抜の手すり」で作る
 *     (d) 近くに「H1000」「笠木」「腰壁」「手すり」の書き込み → その高さの腰壁（low）
 *     (e) 片側が階段、もう片側がホール・廊下・LDK など開いた場所 → 階段の手すり壁（高さ 1,100）。
 *         階段の区画は壁が決まったあとに出来るので、ここでは印だけ付け、settleThinWalls（index.ts から）で決める
 *     (f) 戸のすぐ隣の短い線 → 引戸の引き込みの線。触らない
 *     (g) どれでもない → 壁のまま。社内向けに「要確認」を出す（根拠が足りないので形は決めない）
 *   - 壁の色ではない色の帯（木の色の笠木など）の上の 2 本線は、(a)(b)(c) だけここで扱い、ほかは従来の「腰壁（高さ 1,100）」の処理に任せる
 *   - 屋外（バルコニー・ポーチ）に面する線は、バルコニーの手すりの読み取りの領分なので触らない
 *
 * 壁を線だけで描く図面（塗りが無い・壁の点の 7 割以上が塗りの上に無い）では、塗りの有無で見分けられないので何もしない。
 * 元の動きに戻す切り替えは globalThis.__NO_THIN_LINES。
 *
 * もうひとつ: 壁の端と直交する壁の間の隙間を「印の無い窓」でふさぐ所（walls.ts）で、線の通っていない部分までふさがない
 * ように、線の通る範囲に縮める（trimGapToLines。吹抜の手すりの線が、隣の通路までふさいでいた）。切り替えは __NO_GAP_TRIM。
 */
import type { Floor, Room, RoomType, Vec2 } from '../core/types';
import { isDomaRoom, OUTDOOR_TYPES } from '../core/types';
import { pointInPolygon } from '../core/geometry';

/** 読み取り途中の壁（assemble.ts の WWall のうち、ここで使う分） */
export interface ThinWallLike {
  u: Vec2;
  n: Vec2;
  /** 壁芯の位置（n 方向） */
  o: number;
  /** 壁の範囲（u 方向） */
  t0: number;
  t1: number;
  /** 厚み */
  d: number;
  /** 軸の番号（-1000 以下は曲面の壁を刻んだ切れ端で、位置の持ち方が違うので対象外） */
  g: number;
  topMm?: number;
  openings: { t0: number; t1: number; trimmed?: boolean; cutBack?: [number, number] }[];
}

export interface ThinRoomLike {
  type: RoomType;
  name: string;
}

/**
 * 細い線の区間の扱い:
 *   step = 上がり框・見切り（壁を外す）／low = 腰壁・手すり壁（天端を topMm に）／
 *   thin = ここでは決めない（壁を切り分けて「細い線」の印を付ける。吹抜の縁は 3D が仕様の手すりにし、
 *          階段の縁は階段が決まってから手すり壁にする: settleThinWalls）
 */
export type ThinKind = 'step' | 'low' | 'thin';

export interface ThinSpan<W> {
  wall: W;
  /** 壁の軸の上の区間（t） */
  span: [number, number];
  kind: ThinKind;
  /** low のときの天端（床から mm） */
  topMm?: number;
  /** 両側の部屋（説明用） */
  pair: string;
  /** topMm を図面の書き込みから取ったか */
  noted?: boolean;
}

export interface ThinReading<W> {
  /** 細い線の区間と、その扱い */
  spans: ThinSpan<W>[];
  /** 壁の色の塗りが通っている壁（切られた壁 = 天井までの壁） */
  cut: W[];
}

export interface ThinLineInput<W> {
  walls: W[];
  /** 壁の色の塗り（切られた壁）の多角形 */
  cutPolys: Vec2[][];
  /** 壁の色ではない細長い帯の塗り（木の色の框・笠木） */
  trimBands?: Vec2[][];
  /**
   * trimBands のうち木の色の帯（框・式台の材）。色の帯の上の線を框として外すのは、帯が木の色のときだけ。
   * 灰色の帯（壁に近い色の腰壁・袖壁）は框ではないので、従来の腰壁の処理に任せる（支度部屋と玄関の間の灰色の帯が框として消えていた）
   */
  woodBands?: Vec2[][];
  /** 図面の座標 → その位置の部屋 */
  roomAt: (p: Vec2) => ThinRoomLike | null;
  texts: { str: string; x: number; y: number }[];
  /** 図面の実線（土間のタイルの目地を見る）。無ければ室名だけで框を決める */
  strokes?: { a: Vec2; b: Vec2 }[];
  /** 升目の大きさ（両側の部屋を見る点を、壁の面からこの 2.5 倍だけ離す） */
  res: number;
}

/** 階段の手すり壁・腰壁の標準の高さ */
export const LOW_WALL_TOP_MM = 1100;
/** 細い線とみなす最短の長さ（これより短い塗りの切れ目は、塗りの継ぎ目・柱の間のすき間） */
const MIN_THIN_MM = 300;
/** 腰壁・手すり・「細い線」の印にする最短の長さ（框はこれより短くても外す。短い切れ端を腰壁にしない） */
const MIN_MARK_MM = 600;
/** 手すり・腰壁の向こうが開いた場所とみなす部屋 */
const OPEN_SIDE: RoomType[] = ['hall', 'ldk', 'living', 'dining', 'kitchen', 'entrance', 'other'];

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  poly: Vec2[];
}

function boxes(polys: Vec2[][]): Box[] {
  return polys.map((poly) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const q of poly) {
      if (q.x < minX) minX = q.x;
      if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.y > maxY) maxY = q.y;
    }
    return { minX, minY, maxX, maxY, poly };
  });
}

function inAny(bs: Box[], p: Vec2): boolean {
  for (const b of bs) if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && pointInPolygon(p, b.poly)) return true;
  return false;
}

/**
 * 腰壁・手すりの高さの書き込み（「H1000」「H=1,100」「笠木 D300 H1000」「腰壁」「手すり」）。
 * 高さの数字があればその mm、言葉だけなら標準の高さ、どちらも無ければ null。
 * 天井高（CH）・窓の高さ（サッシ記号）・家具の寸法（W…D…H… の並び）は腰壁の高さではない
 */
export function lowWallNote(str: string): number | null {
  const s = str.normalize('NFKC').replace(/[,，\s]/g, '');
  const word = /笠木|腰壁|腰かべ|手すり|手摺|てすり/.test(s);
  if (!word) return null;
  const m = /(?<![A-Za-z])H=?(\d{3,4})(?!\d)/i.exec(s);
  if (m) {
    const h = +m[1];
    if (h >= 600 && h <= 1500) return h;
  }
  return LOW_WALL_TOP_MM;
}

/**
 * 細い線の区間 [s0, s1] の片側（sign = +1 は n の向き）に、土間のタイルの目地があるか。
 * タイルの目地は格子: 細い線に突き当たって止まる直交の線が 3 本以上（60cm に 1 本以上）あり、
 * かつ細い線と平行な目地が面から 65cm 以内を区間の半分以上にわたって通る。
 * 階段の段の線（直交の線だけが並ぶ）や、家具の縁（1〜2 本）は目地ではない
 */
export function tileJointsBeside(w: ThinWallLike, s0: number, s1: number, sign: 1 | -1, strokes: { a: Vec2; b: Vec2 }[]): boolean {
  const face = w.o + (sign * w.d) / 2;
  const butt = new Set<number>();
  const para: [number, number][] = [];
  for (const sg of strokes) {
    const ta = sg.a.x * w.u.x + sg.a.y * w.u.y;
    const tb = sg.b.x * w.u.x + sg.b.y * w.u.y;
    if (Math.max(ta, tb) < s0 - 20 || Math.min(ta, tb) > s1 + 20) continue;
    // 面からの距離（外向きが正）
    const da = (sg.a.x * w.n.x + sg.a.y * w.n.y - face) * sign;
    const db = (sg.b.x * w.n.x + sg.b.y * w.n.y - face) * sign;
    const L = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
    if (L < 150) continue;
    if (Math.abs(ta - tb) <= L * 0.1) {
      // 直交の線: 近い端が面に届き（±25mm）、遠い端が 15cm 以上外にある
      const near = Math.min(da, db);
      const far = Math.max(da, db);
      if (near >= -25 && near <= 25 && far >= 150) butt.add(Math.round(ta / 30));
    } else if (Math.abs(da - db) <= L * 0.1) {
      // 平行の線: 面から 8〜65cm
      const dist = (da + db) / 2;
      if (dist >= 80 && dist <= 650) para.push([Math.max(s0, Math.min(ta, tb)), Math.min(s1, Math.max(ta, tb))]);
    }
  }
  const span = s1 - s0;
  if (butt.size < 3 || butt.size < span / 600) return false;
  para.sort((p, q) => p[0] - q[0]);
  let cov = 0;
  let end = -Infinity;
  for (const [a, b] of para) {
    if (b <= end) continue;
    cov += b - Math.max(a, end);
    end = b;
  }
  return cov >= span * 0.5;
}

/**
 * 壁のうち、壁の色の塗りが通っていない区間（細い 2 本線）を拾い、両側の部屋と書き込みから扱いを決める。
 * 壁の配列は変えない（切る・低くするのは呼び出し側）
 */
export function classifyThinWalls<W extends ThinWallLike>(input: ThinLineInput<W>): ThinReading<W> {
  const { walls, roomAt, res } = input;
  if (!input.cutPolys.length) return { spans: [], cut: [] };
  const cut = boxes(input.cutPolys);
  const band = boxes(input.trimBands ?? []);
  const wood = boxes(input.woodBands ?? []);
  const at = (w: ThinWallLike, t: number, s = 0): Vec2 => ({ x: w.u.x * t + w.n.x * (w.o + s), y: w.u.y * t + w.n.y * (w.o + s) });
  /** 壁芯と、厚みの 1/4 ずつ両側へ寄せた点のどれかが塗りの中なら「塗られている」 */
  const onCut = (w: ThinWallLike, t: number) => [0, w.d * 0.25, -w.d * 0.25].some((s) => inAny(cut, at(w, t, s)));

  // この図面が「壁を塗りで描く」図面か: 壁の点の 7 割以上が塗りの上（線だけで壁を描く図面では、塗りの有無は根拠にならない）
  interface Sample {
    t: number;
    cut: boolean;
  }
  const samples = new Map<W, Sample[]>();
  let all = 0;
  let onFill = 0;
  for (const w of walls) {
    if (w.g <= -1000) continue;
    const L = w.t1 - w.t0;
    if (L < 100) continue;
    const ss: Sample[] = [];
    for (let t = w.t0 + 50; t <= w.t1 - 50 + 1e-6; t += 100) {
      const c = onCut(w, t);
      ss.push({ t, cut: c });
      all++;
      if (c) onFill++;
    }
    samples.set(w, ss);
  }
  if (all < 40 || onFill < all * 0.7) return { spans: [], cut: [] };

  /** 高さの書き込み: 区間の近く（壁に沿って区間の中〜両端 600mm、直交方向に 1,500mm 以内）の「笠木 H1000」など */
  const notedTop = (w: ThinWallLike, sp: [number, number]): number | null => {
    let noted: number | null = null;
    for (const tx of input.texts) {
      const h = lowWallNote(tx.str);
      if (h == null) continue;
      const along = tx.x * w.u.x + tx.y * w.u.y;
      const across = Math.abs(tx.x * w.n.x + tx.y * w.n.y - w.o);
      if (along < sp[0] - 600 || along > sp[1] + 600 || across > 1500) continue;
      if (noted == null || h !== LOW_WALL_TOP_MM) noted = h;
    }
    return noted;
  };

  const out: ThinSpan<W>[] = [];
  const cutWalls: W[] = [];
  for (const [w, ss] of samples) {
    if (w.topMm != null) continue;
    // 点の半分以上が塗りの上にある壁は「切られた壁」（細い線の区間は、あとで切り分けて印を付け直す）
    if (ss.length && ss.filter((q) => q.cut).length >= ss.length * 0.5) cutWalls.push(w);
    const runs: [number, number][] = [];
    let run: [number, number] | null = null;
    for (const s of ss) {
      const inOpening = w.openings.some((op) => s.t >= op.t0 - 60 && s.t <= op.t1 + 60);
      if (!s.cut && !inOpening) run = run ? [run[0], s.t + 50] : [s.t - 50, s.t + 50];
      else if (run) {
        runs.push(run);
        run = null;
      }
    }
    if (run) runs.push(run);
    for (const sp of runs) {
      if (sp[1] - sp[0] < MIN_THIN_MM) continue;
      // 両側の部屋（区間の中の点ごとに見て、いちばん多い組）
      const off = w.d / 2 + 2.5 * res;
      const votes = new Map<string, { a: ThinRoomLike | null; b: ThinRoomLike | null; n: number }>();
      let n = 0;
      let onBand = 0;
      let onWood = 0;
      for (let t = sp[0] + 50; t <= sp[1] - 50 + 1e-6; t += 100) {
        const a = roomAt(at(w, t, off));
        const b = roomAt(at(w, t, -off));
        const key = `${a?.name ?? '-'}|${b?.name ?? '-'}`;
        const v = votes.get(key) ?? { a, b, n: 0 };
        v.n++;
        votes.set(key, v);
        n++;
        if (band.length && inAny(band, at(w, t))) onBand++;
        if (wood.length && inAny(wood, at(w, t))) onWood++;
      }
      const top = [...votes.values()].sort((p, q) => q.n - p.n)[0];
      if (!top || !top.a || !top.b || top.n < n * 0.6) {
        // 両側の部屋がまだ決まらない所（階段の区画は、このあとの階段の読み取りで出来る）: 屋内の線なら印だけ付けて、
        // 階段と部屋が決まったあとの settleThinWalls に任せる。屋外に面する所・部屋の無い所は触らない
        const vs = [...votes.values()];
        const outdoor = vs.some((v) => (v.a && OUTDOOR_TYPES.includes(v.a.type)) || (v.b && OUTDOOR_TYPES.includes(v.b.type)));
        const roomed = vs.reduce((acc, v) => acc + (v.a || v.b ? v.n : 0), 0);
        const inside = vs.reduce((acc, v) => acc + (v.a && v.b ? v.n : 0), 0);
        const name = vs.find((v) => v.a || v.b);
        if (!outdoor && sp[1] - sp[0] >= MIN_MARK_MM && roomed >= n * 0.9 && inside >= n * 0.3 && name) {
          const pair = `${(name.a ?? name.b)!.name}の縁`;
          const h = notedTop(w, sp);
          // 高さの書き込みがあれば、それが根拠（部屋が決まるのを待たずに腰壁にする）
          if (h != null) out.push({ wall: w, span: sp, kind: 'low', topMm: h, pair, noted: true });
          else out.push({ wall: w, span: sp, kind: 'thin', pair });
        }
        continue;
      }
      const { a, b } = top;
      // 屋外（バルコニー・ポーチ・テラス）に面する細い線は、バルコニーの手すり・塀の読み取りの領分
      if (OUTDOOR_TYPES.includes(a.type) || OUTDOOR_TYPES.includes(b.type)) continue;
      const pair = a === b ? `${a.name}の中` : `${a.name}と${b.name}の間`;
      const banded = onBand >= n * 0.5;
      const isVoid = a.type === 'void' || b.type === 'void';
      const isStair = a.type === 'stairs' || b.type === 'stairs';
      // 上がり框・土間の見切り: 片側が土間の部屋、または片側にだけタイルの目地がある（室名が土間でなくても、目地の止まる線は框）
      // 色の帯の上は、木の色の帯（框の材）のときだけ框にする
      if (!isVoid && (!banded || onWood >= n * 0.5)) {
        const doma = a !== b && (isDomaRoom(a) || isDomaRoom(b));
        let tiled = false;
        if (!doma && !isStair && input.strokes?.length) {
          const tp = tileJointsBeside(w, sp[0], sp[1], 1, input.strokes);
          const tm = tileJointsBeside(w, sp[0], sp[1], -1, input.strokes);
          tiled = tp !== tm;
        }
        if (doma || tiled) {
          out.push({ wall: w, span: sp, kind: 'step', pair });
          continue;
        }
      }
      // 吹抜の縁: 壁を切り分けて印だけ付ける（3D が仕様の手すりにする。色の帯の上でも同じ）
      if (isVoid) {
        if (sp[1] - sp[0] >= MIN_MARK_MM) out.push({ wall: w, span: sp, kind: 'thin', pair });
        continue;
      }
      // 色の帯（笠木など）の上は、従来の腰壁の処理に任せる
      if (banded) continue;
      const noted = notedTop(w, sp);
      if (sp[1] - sp[0] < MIN_MARK_MM) continue;
      if (noted != null) {
        out.push({ wall: w, span: sp, kind: 'low', topMm: noted, pair, noted: true });
        continue;
      }
      const stairA = a.type === 'stairs';
      const stairB = b.type === 'stairs';
      if (stairA !== stairB && OPEN_SIDE.includes((stairA ? b : a).type)) {
        out.push({ wall: w, span: sp, kind: 'low', topMm: LOW_WALL_TOP_MM, pair });
        continue;
      }
      // 戸のすぐ隣の短い線は、引戸の引き込みの線（戸の幅までの長さ）。壁のままで、要確認にもしない
      const pocket = w.openings.some(
        (op) => (Math.abs(op.t1 - sp[0]) <= 200 || Math.abs(op.t0 - sp[1]) <= 200) && sp[1] - sp[0] <= op.t1 - op.t0 + 200,
      );
      if (pocket) continue;
      out.push({ wall: w, span: sp, kind: 'thin', pair });
    }
  }
  return { spans: out, cut: cutWalls };
}

/**
 * 見分けた細い線を壁に反映する。切る・低くする・印を付けるのは呼び出し側の関数（assemble.ts の cutWallSpans・splitWallSpans）。
 * 返り値は、社内向けのお知らせ（warnings）に足す文
 */
export function applyThinSpans<W>(
  spans: ThinSpan<W>[],
  level: number,
  ops: {
    /** 区間を壁から切り取る */
    cut: (w: W, spans: [number, number][]) => void;
    /** 区間を、天端 topMm の低い壁として切り分ける */
    lower: (w: W, spans: [number, number][], topMm: number) => void;
    /** 区間を切り分けて「細い線」の印を付ける */
    mark: (w: W, spans: [number, number][]) => void;
  },
  trace?: string[],
): string[] {
  const notes: string[] = [];
  const len = (s: ThinSpan<W>) => Math.round(s.span[1] - s.span[0]);
  const fmt = (mm: number) => Math.round(mm).toLocaleString();
  const byWall = new Map<W, ThinSpan<W>[]>();
  for (const s of spans) (byWall.get(s.wall) ?? byWall.set(s.wall, []).get(s.wall)!).push(s);
  const steps: ThinSpan<W>[] = [];
  const lows: ThinSpan<W>[] = [];
  for (const [w, ss] of byWall) {
    // 1 本の壁に種類の違う区間があるときは、框（壁を外す）を先に。切ると壁が別の物に入れ替わるので、残りは印を付けず今のまま
    const st = ss.filter((s) => s.kind === 'step');
    const lo = ss.filter((s) => s.kind === 'low');
    // 腰壁と同じ壁にある「細い線」の区間は、切り分けると壁が入れ替わるので今のまま（まれ）
    const th = ss.filter((s) => s.kind === 'thin');
    if (st.length) {
      ops.cut(
        w,
        st.map((s) => s.span),
      );
      steps.push(...st);
    } else if (lo.length) {
      // 高さの違う区間は 1 本の壁では同じ高さにそろえる（書き込みのある高さを優先）
      const top = lo.find((s) => s.noted)?.topMm ?? lo[0].topMm ?? LOW_WALL_TOP_MM;
      ops.lower(
        w,
        lo.map((s) => s.span),
        top,
      );
      lows.push(...lo.map((s) => ({ ...s, topMm: top })));
    } else if (th.length) {
      ops.mark(
        w,
        th.map((s) => s.span),
      );
    }
  }
  if (steps.length) {
    const where = [...new Set(steps.map((s) => s.pair))];
    notes.push(
      `${level}階: 壁の色で塗られていない細い線 ${steps.length} か所（${where.slice(0, 2).join('・')}${where.length > 2 ? ' ほか' : ''}・計 ${fmt(steps.reduce((n, s) => n + len(s), 0))}mm）は、上がり框・土間の見切りとして読み、壁にしていません。壁のときは、方眼の修正画面で壁を足してください`,
    );
  }
  if (lows.length) {
    const where = [...new Set(lows.map((s) => s.pair))];
    const tops = [...new Set(lows.map((s) => fmt(s.topMm ?? LOW_WALL_TOP_MM)))];
    notes.push(
      `${level}階: 壁の色で塗られていない細い線 ${lows.length} か所（${where.slice(0, 2).join('・')}${where.length > 2 ? ' ほか' : ''}）を、腰壁・手すり壁（高さ ${tops.join('・')}mm${lows.some((s) => s.noted) ? '。図面の書き込みから' : ''}）として読みました。天井までの壁のときは、3D の「窓・戸」の道具で壁をクリックして高さを直してください`,
    );
  }
  if (trace)
    for (const s of spans) {
      const w = s.wall as unknown as ThinWallLike;
      const p = (t: number) => `${Math.round(w.u.x * t + w.n.x * w.o)},${Math.round(w.u.y * t + w.n.y * w.o)}`;
      trace.push(`${level}F 細い線: ${s.pair} ${len(s)}mm（${p(s.span[0])}–${p(s.span[1])}）→ ${s.kind}${s.topMm != null ? ` ${s.topMm}` : ''}${s.noted ? '（書き込み）' : ''}`);
    }
  return notes;
}

/**
 * 壁の端から直交する壁までの隙間 [gs, ge] を、帯の中の線（壁芯から厚みの半分以内を通る平行線）が通っている範囲に縮める。
 * 線の無い端が 600mm 未満なら元のまま。線の通る範囲が 250mm に満たなければ null（開口にしない）
 */
export function trimGapToLines(lines: { o: number; t0: number; t1: number }[], o: number, d: number, gs: number, ge: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of lines) {
    if (Math.abs(l.o - o) > d / 2 + 4) continue;
    const a = Math.max(gs, l.t0);
    const b = Math.min(ge, l.t1);
    if (b - a < 40) continue;
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  if (!(hi > lo)) return null;
  const t0 = lo - gs >= 600 ? lo : gs;
  const t1 = ge - hi >= 600 ? hi : ge;
  return t1 - t0 >= 250 ? [t0, t1] : null;
}

/**
 * 線の通る範囲に縮めた「印の無い窓」（trimGapToLines）のうち、両側が同じ区画のもの（階段の中央の手すりの線など）。
 * 縮める前は、隙間いっぱいの窓が区画を 2 つに割り、「印の無い開口は部屋に戻す」処理で壁ごと外れていた。
 * 縮めると区画を割らなくなり、その処理に掛からずに壁と建具だけが部屋の中に残るので、呼び出し側で同じように壁から切り取る
 */
export function trimmedSpansInOneRoom<W extends ThinWallLike>(walls: W[], labelAt: (p: Vec2) => number, res: number): { wall: W; span: [number, number]; label: number; op: W['openings'][number] }[] {
  const out: { wall: W; span: [number, number]; label: number; op: W['openings'][number] }[] = [];
  for (const w of walls) {
    const off = w.d / 2 + 2.5 * res;
    for (const op of w.openings) {
      if (!op.trimmed) continue;
      let same = 0;
      let label = 0;
      const N = 5;
      for (let k = 0; k < N; k++) {
        const t = op.t0 + ((op.t1 - op.t0) * (k + 0.5)) / N;
        // 面のすぐ外が区画の無い升（段の塗り・線の上）なら、60cm 先までで最初に当たる区画を見る。屋外まで何も無ければ 0 のまま（= 同じ区画とは言えない）
        const side = (sign: 1 | -1): number => {
          for (let e = off; e <= off + 600; e += res) {
            const l = labelAt({ x: w.u.x * t + w.n.x * (w.o + sign * e), y: w.u.y * t + w.n.y * (w.o + sign * e) });
            if (l > 0) return l;
          }
          return 0;
        };
        const a = side(1);
        if (a > 0 && a === side(-1)) {
          same++;
          label = a;
        }
      }
      if (same >= N - 1) out.push({ wall: w, span: [op.t0, op.t1], label, op });
    }
  }
  return out;
}

/**
 * 縮めた「印の無い窓」の両側が同じ区画で、その区画に「吹抜」の室名があるもの: 縮める前の隙間いっぱいに戻す（walls を書き換え、戻した区間を返す）。
 * 階段の縁の線が外壁から途中までしか無く、その先（壁の端の側）が何も描かれていないホールのとき、縮めると
 * ホールの床が線の先から吹抜の区画に流れ込み、ホールに面したトイレ・洗面の前が吹抜になっていた（地下つきの 2 階建ての 2 階）。
 * 呼び出し側は、返した区間を升に壁として描き足してから区画を決め直す
 */
export function restoreTrimmedIntoVoid<W extends ThinWallLike>(walls: W[], labelAt: (p: Vec2) => number, voidLabels: Set<number>, res: number): { wall: W; span: [number, number] }[] {
  const out: { wall: W; span: [number, number] }[] = [];
  for (const { wall, label, op } of trimmedSpansInOneRoom(walls, labelAt, res)) {
    if (!op.cutBack || !voidLabels.has(label)) continue;
    op.t0 -= op.cutBack[0];
    op.t1 += op.cutBack[1];
    op.trimmed = false;
    wall.t0 = Math.min(wall.t0, op.t0);
    wall.t1 = Math.max(wall.t1, op.t1);
    out.push({ wall, span: [op.t0, op.t1] });
  }
  return out;
}

/**
 * 階段・部屋が決まったあとの仕上げ（階ごと）: 「細い線」の印（drawn: 'thin'）の付いた内壁のうち、
 * 片側が階段、もう片側がホール・廊下・LDK など開いた場所のものを、階段の手すり壁（高さ 1,100）にする。
 * 吹抜の縁は触らない（3D が仕様の「吹抜の手すり」で作る）。どちらでもない物は壁のままにして、場所を返す（社内向けの「要確認」）
 */
export function settleThinWalls(f: Floor): { lowered: number; unknown: string[] } {
  const roomAt = (p: Vec2): Room | undefined => f.rooms.find((r) => pointInPolygon(p, r.polygon));
  const inStair = (p: Vec2) => f.stairs.some((s) => p.x > s.minX && p.x < s.maxX && p.y > s.minY && p.y < s.maxY);
  let lowered = 0;
  const unknown: string[] = [];
  for (const w of f.walls) {
    if (w.drawn !== 'thin' || w.exterior || w.topMm != null || w.arc) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < MIN_MARK_MM) continue;
    if (f.openings.some((o) => o.wallId === w.id)) continue;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const off = w.thickness / 2 + 150;
    // 壁に沿った 3 点で両側を見る（多数決）
    let voidN = 0;
    let stairPlus = 0;
    let stairMinus = 0;
    let openPlus = 0;
    let openMinus = 0;
    let names: [string, string] = ['', ''];
    for (const k of [0.25, 0.5, 0.75]) {
      const c = { x: w.a.x + ux * L * k, y: w.a.y + uy * L * k };
      const pp = { x: c.x - uy * off, y: c.y + ux * off };
      const pm = { x: c.x + uy * off, y: c.y - ux * off };
      const rp = roomAt(pp);
      const rm = roomAt(pm);
      if (rp?.type === 'void' || rm?.type === 'void') voidN++;
      const sp = rp?.type === 'stairs' || inStair(pp);
      const sm = rm?.type === 'stairs' || inStair(pm);
      if (sp) stairPlus++;
      if (sm) stairMinus++;
      if (!sp && rp && OPEN_SIDE.includes(rp.type)) openPlus++;
      if (!sm && rm && OPEN_SIDE.includes(rm.type)) openMinus++;
      if (k === 0.5) names = [rp?.name ?? '', rm?.name ?? ''];
    }
    if (voidN >= 2) continue;
    if ((stairPlus >= 2 && openMinus >= 2) || (stairMinus >= 2 && openPlus >= 2)) {
      w.topMm = LOW_WALL_TOP_MM;
      lowered++;
      continue;
    }
    if (stairPlus >= 2 && stairMinus >= 2) continue;
    unknown.push(names[0] && names[1] ? (names[0] === names[1] ? `${names[0]}の中` : `${names[0]}と${names[1]}の間`) : names[0] || names[1] || '室名の無い所');
  }
  return { lowered, unknown: [...new Set(unknown)] };
}

/** settleThinWalls の結果を、社内向けのお知らせの文にする */
export function thinWallNotes(level: number, r: { lowered: number; unknown: string[] }): string[] {
  const out: string[] = [];
  if (r.lowered) out.push(`${level}階: 階段の縁の、壁の色で塗られていない細い線 ${r.lowered} か所を、手すり壁（高さ ${LOW_WALL_TOP_MM.toLocaleString()}mm）として読みました。天井までの壁のときは、3D の「窓・戸」の道具で壁をクリックして高さを直してください`);
  if (r.unknown.length)
    out.push(
      `${level}階: 壁の色で塗られていない細い線（${r.unknown.slice(0, 2).join('・')}${r.unknown.length > 2 ? ' ほか' : ''}）は、天井までの壁ではない可能性があります（腰壁・見切り・建具の枠）。いまは壁のままにしています。図面を確かめて、違えば 3D の「窓・戸」の道具で高さを直すか、方眼の修正画面で壁を外してください`,
    );
  return out;
}
