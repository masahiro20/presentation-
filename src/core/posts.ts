/**
 * 柱（Floor.posts）の決まりごと（three 非依存の純関数）。
 *
 * - 柱はその階の床から立つ。管柱・独立柱は上の階の床（最上階なら軒の高さ）まで、通し柱は 1 階から最上階の上まで。
 * - 2 階の張り出し（オーバーハング）: 上の階の外形の角が下の階の外形の外に出ている所。
 *   四半間（455）までは梁の持ち出しで納まる。半間（910。メーターモジュールは 1,000）ちょうども梁の持ち出しで納めるのがふつう。
 *   それを超える張り出しは、下の階の壁か柱で受ける（1 間 = 1,820 を梁だけで持ち出すのは在来の木造では無理がある）。
 * - 壁の中に入る柱（壁の芯から壁厚の半分以内）は 3D では壁に隠れるので描かない。図面では□で描く。
 *
 * 読み込み直後にツールが足す柱（planOverhangPosts）の決まり:
 * - 図面に描いてある壁・柱の印で受けられる所には足さない。受ける物（下の階の本体・上の階の真下の壁・柱）から半間までの角は、
 *   梁の持ち出しで納まる（本体からの半間の張り出しも、袖壁の先の半間の持ち出しも同じ）。
 * - 足すのは「張り出しの角」と、間口が FREE_SPAN_MAX を超えるときの「下の階の壁の通りの延長」だけ。
 *   間口を等分した位置には立てない（駐車スペース・アプローチの真ん中に柱が立ち、図面の車が入らなくなる）。
 * - 図面の車・玄関や戸・シャッター・窓の前には立てない。立てられなかった所と、柱なしで渡す長い間口は「要確認」に出す。
 * - 太さは受ける階の数と張り出しの深さで決める（2 層ぶんを受けるピロティの柱を 120 の細い柱にしない）。
 */
import { pointInPolygon } from './geometry';
import { ATTACHED_WALL_REACH, carriesUpperFloor, wallDistToOutline } from './supportWalls';
import type { BuildingModel, Floor, Post, Vec2, Wall } from './types';

/** 張り出しの柱を勧める深さ（mm）。これ未満は梁の持ち出しで納まる */
export const OVERHANG_POST_MIN = 455;
/** 柱が無いと警告する深さ（mm。半間） */
export const OVERHANG_POST_WARN = 910;
/** 張り出しの辺に立てる柱の間隔の上限（mm、1.5 間。修正画面の「張り出しの足元に柱を置く」の提案） */
export const OVERHANG_POST_SPACING = 2730;
/**
 * 柱なしで渡す間口の上限（mm、4 間）。2 台並列の駐車スペース（3〜3.5 間 = 5,460〜6,370）は両側の壁と大梁（鉄骨・集成材）で
 * 渡すのがふつうなので、ここまでは柱を足さない。超えるときだけ、下の階の壁の通りの延長に足す
 */
export const FREE_SPAN_MAX = 7280;
/** 柱なしで渡す間口がこれ（2.5 間）を超えたら、社内向けに「大梁か柱かを確認」と出す */
export const FREE_SPAN_NOTE = 4550;

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/** 点から外形（複数の輪）の辺までの最短距離 */
function distToOutline(p: Vec2, loops: Vec2[][]): number {
  let d = Infinity;
  for (const l of loops) for (let i = 0; i < l.length; i++) d = Math.min(d, segDist(p, l[i], l[(i + 1) % l.length]));
  return d;
}

function insideOutline(p: Vec2, loops: Vec2[][]): boolean {
  return loops.some((l) => l.length >= 3 && pointInPolygon(p, l));
}

/** 上の階の輪が下の階の外形と重なるか（頂点のどちらかが相手の内側か、辺どうしが近い） */
function touches(loop: Vec2[], low: Vec2[][]): boolean {
  if (loop.some((p) => insideOutline(p, low) || distToOutline(p, low) <= 100)) return true;
  return low.some((l) => l.some((p) => pointInPolygon(p, loop)));
}

export interface OverhangPoint {
  p: Vec2;
  /** 下の階の外壁からの張り出しの深さ (mm) */
  depth: number;
  /** 角（外形の頂点）か、長い辺の途中か */
  corner: boolean;
}

/**
 * 上の階の外形のうち、下の階の外形の外に出ている点（張り出しの足元の候補）。
 * 角に加え、張り出した辺が 1.5 間を超えるときは途中にも等間隔に置く。
 * - 下の階の壁（車庫・ポーチの袖壁など外形の外の壁も）の上に載る点は壁の柱で受けるので除く
 * - 下の階とまったく重ならない上の階の輪は張り出しではなく読み違い（別棟・凡例など）として除く
 */
export function overhangPoints(lower: Floor, upper: Floor): OverhangPoint[] {
  const low = lower.outline.filter((l) => l.length >= 3);
  if (!low.length) return [];
  const out: OverhangPoint[] = [];
  const onWall = (p: Vec2) => lower.walls.some((w) => segDist(p, w.a, w.b) <= w.thickness / 2 + 150);
  const off = (p: Vec2) => !insideOutline(p, low) && distToOutline(p, low) > 100;
  const outside = (p: Vec2) => off(p) && !onWall(p);
  for (const loop of upper.outline) {
    const n = loop.length;
    if (n < 3 || !touches(loop, low)) continue;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      if (outside(a)) out.push({ p: { x: Math.round(a.x), y: Math.round(a.y) }, depth: distToOutline(a, low), corner: true });
      // 辺の両端が外に出ていて長ければ途中にも
      if (off(a) && off(b)) {
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        const k = Math.ceil(L / OVERHANG_POST_SPACING);
        for (let j = 1; j < k; j++) {
          const p = { x: Math.round(a.x + ((b.x - a.x) * j) / k), y: Math.round(a.y + ((b.y - a.y) * j) / k) };
          if (outside(p)) out.push({ p, depth: distToOutline(p, low), corner: false });
        }
      }
    }
  }
  return out;
}

/** その点の近く（300mm 以内）に柱があるか */
export function hasPostNear(posts: Post[] | undefined, p: Vec2, tol = 300): boolean {
  return !!posts?.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= tol);
}

/** 張り出しの足元に立てる柱の提案（下の階に置く独立柱）。既に柱がある所は除く */
export function suggestOverhangPosts(lower: Floor, upper: Floor, size = 105): Post[] {
  const out: Post[] = [];
  let k = 0;
  for (const o of overhangPoints(lower, upper)) {
    if (o.depth < OVERHANG_POST_MIN) continue;
    if (hasPostNear(lower.posts, o.p) || out.some((q) => Math.hypot(q.x - o.p.x, q.y - o.p.y) < 300)) continue;
    // 柱の芯を上の階の外形の角（外壁の芯）に置く
    out.push({ id: `F${lower.level}-P-oh${++k}-${o.p.x}-${o.p.y}`, x: o.p.x, y: o.p.y, size, kind: 'free', auto: true });
  }
  return out;
}

/** 柱が壁の中に入っているか（壁の芯から壁厚の半分以内。端の少し外まで含む） */
export function postInWall(p: Post, walls: Wall[]): boolean {
  return walls.some((w) => segDist(p, w.a, w.b) <= w.thickness / 2 + 5);
}

/** 柱の高さの範囲（GL からの mm）: 床から、管柱・独立柱は上の階の床（最上階は壁の上端）まで、通し柱は最上階の上まで */
export function postSpan(model: BuildingModel, f: Floor, p: Post): { y0: number; y1: number } {
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  const top = floors[floors.length - 1];
  const next = floors.find((x) => x.level === f.level + 1);
  const y0 = f.elevation;
  if (p.kind === 'toshi') return { y0, y1: top.elevation + top.height };
  return { y0, y1: next ? next.elevation : f.elevation + f.height };
}

/** 柱の向き確認用の短い説明（一覧・図面の注記） */
export function postLabel(p: Post): string {
  const k = p.kind === 'toshi' ? '通し柱' : p.kind === 'free' ? '独立柱' : '管柱';
  return `${k} ${p.round ? `φ${p.size}` : `${p.size}角`}`;
}

/** 張り出しの柱を足すかどうかを決める材料 */
export interface OverhangContext {
  /** 木造のモジュール（910 / 1000）。半間ちょうどの張り出しは柱なしで納める */
  moduleSize?: number;
  /** 全部の階（上に何層載るかで柱の太さを決める）。無ければ 1 層 */
  floors?: Floor[];
  /**
   * 図面の柱の印（ツールが足したのではない柱）が張り出しの下にあれば、設計士が受け方を決めているとみて、柱を足さない
   * （読み込み直後は true。チェックで「受ける物の無い角」を数えるときは false）
   */
  trustDrawn?: boolean;
}

export interface OverhangPlan {
  /** ツールが足す柱（auto: true。修正画面の「柱」に「自動の提案」と出る） */
  posts: Post[];
  /** 柱を足したい位置だが、車・戸・窓の前なので立てなかった所 */
  skipped: { p: Vec2; why: string }[];
  /** 柱なしで渡す間口のうち、いちばん長いもの（mm。張り出しが半間を超える所だけ数える） */
  maxFreeSpan: number;
  /** 階の重ね位置の読み違いが疑われる（張り出しの点が多すぎる）ので、何も足さなかった */
  doubtful: boolean;
}

/** 図面の車 1 台の、柱を立てない範囲（mm。車体 1,850 × 4,700 に乗り降りの余裕を足した半分の寸法） */
const CAR_HALF_LEN = 2600;
const CAR_HALF_WID = 1250;

/**
 * その位置に柱を立てると、車の出入り・人の通り道・窓をふさぐか。ふさぐときは理由（社内向けの短い言葉）を返す。
 * - 図面の車の記号（1 階の exterior.cars）の上と、その両脇の乗り降りの幅
 * - 下の階の外まわりの戸・玄関・開口（前 1,820）、シャッター（前 6,000 = 車の奥行き）、窓（前 1,365）の正面
 */
export function postBlocked(lower: Floor, p: Vec2, size = 120): string | null {
  const h = size / 2;
  for (const c of lower.exterior?.cars ?? []) {
    const r = (c.rot * Math.PI) / 180;
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const along = dx * Math.cos(r) + dy * Math.sin(r);
    const side = -dx * Math.sin(r) + dy * Math.cos(r);
    if (Math.abs(along) <= CAR_HALF_LEN + h && Math.abs(side) <= CAR_HALF_WID + h) return '図面の車の位置';
  }
  const low = lower.outline.filter((l) => l.length >= 3);
  for (const o of lower.openings) {
    const w = lower.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
    if (t < o.t0 - h - 100 || t > o.t1 + h + 100) continue;
    const d = Math.abs(-(p.x - w.a.x) * u.y + (p.y - w.a.y) * u.x);
    // 外まわりの開口だけ（壁の片側が外形の外）。室内の戸は関係ない
    const m = { x: w.a.x + (u.x * (o.t0 + o.t1)) / 2, y: w.a.y + (u.y * (o.t0 + o.t1)) / 2 };
    const outer = w.exterior || [1, -1].some((sg) => !insideOutline({ x: m.x - u.y * sg * (w.thickness / 2 + 200), y: m.y + u.x * sg * (w.thickness / 2 + 200) }, low));
    if (!outer) continue;
    const reach = o.kind === 'shutter' ? 6000 : o.kind === 'window' ? 1365 : 1820;
    if (d <= reach) return o.kind === 'shutter' ? '車庫の出入口の前' : o.kind === 'window' ? '窓の前' : o.kind === 'entrance' ? '玄関の前' : '戸・出入口の前';
  }
  return null;
}

/** 柱の太さ（角柱の一辺 mm）: 受ける階の数と張り出しの深さで決める */
export function overhangPostSize(layers: number, depth: number): number {
  const deep = depth >= 2730;
  if (layers >= 2) return deep ? 180 : 150;
  return deep ? 150 : 120;
}

/**
 * 読み込み直後にツールが足す張り出しの柱（決まりはファイルの先頭）。
 * 張り出しの点が多すぎる（11 か所以上）ときは階の位置合わせの読み違いの疑いが強いので置かない（doubtful）
 */
export function planOverhangPosts(lower: Floor, upper: Floor, ctx: OverhangContext = {}): OverhangPlan {
  const plan: OverhangPlan = { posts: [], skipped: [], maxFreeSpan: 0, doubtful: false };
  const low = lower.outline.filter((l) => l.length >= 3);
  if (!low.length) return plan;
  const rough = overhangPoints(lower, upper).filter((o) => o.depth >= OVERHANG_POST_MIN);
  if (!rough.length) return plan;
  if (rough.length > 10) {
    plan.doubtful = true;
    return plan;
  }
  // 半間ちょうど（910 / 1,000）の持ち出しは梁で納める。それを超える（+50 の読み取りの誤差を見込む）所だけ受ける物が要る
  const reach = (ctx.moduleSize ?? OVERHANG_POST_WARN) + 50;
  // 受ける物: 下の階の本体（外形）、上の階まで届く壁（家に取り付く壁・上の階の真下の袖壁や控え壁・柱の印の短い壁）、柱。
  // 上の階の真下に無い離れた壁は塀（低い壁）なので数えない
  const carrying = lower.walls.filter((w) => wallDistToOutline(w, low) <= ATTACHED_WALL_REACH || carriesUpperFloor(w, upper.outline));
  const supportDist = (p: Vec2): number => {
    if (insideOutline(p, low)) return 0;
    let d = distToOutline(p, low);
    for (const w of carrying) d = Math.min(d, segDist(p, w.a, w.b));
    for (const q of [...(lower.posts ?? []), ...plan.posts]) d = Math.min(d, Math.hypot(q.x - p.x, q.y - p.y));
    return d;
  };
  const needs = (p: Vec2) => supportDist(p) > reach;
  const layersAt = (p: Vec2) =>
    Math.max(1, (ctx.floors ?? [upper]).filter((f) => f.level >= upper.level && (insideOutline(p, f.outline) || distToOutline(p, f.outline.filter((l) => l.length >= 3)) <= 150)).length);
  let k = 0;
  const tryPost = (p0: Vec2): boolean => {
    const p = { x: Math.round(p0.x), y: Math.round(p0.y) };
    const size = overhangPostSize(layersAt(p), distToOutline(p, low));
    const why = postBlocked(lower, p, size);
    if (why) {
      if (!plan.skipped.some((q) => Math.hypot(q.p.x - p.x, q.p.y - p.y) < 300)) plan.skipped.push({ p, why });
      return false;
    }
    plan.posts.push({ id: `F${lower.level}-P-oh${++k}-${p.x}-${p.y}`, x: p.x, y: p.y, size, kind: 'free', auto: true });
    return true;
  };
  const loops = upper.outline.filter((l) => l.length >= 3 && touches(l, low));
  // 図面に柱の印がある張り出し（本体の外・上の階の真下に、ツールが足したのではない柱がある）は、設計士の受け方に従う
  const drawn = (lower.posts ?? []).some((q) => !q.auto && !insideOutline(q, low) && distToOutline(q, low) > 100 && (insideOutline(q, loops) || distToOutline(q, loops) <= 250));
  const add = !(ctx.trustDrawn && drawn);
  // 1) 張り出しの角: 受ける物から半間を超えて離れた角に立てる
  if (add) for (const loop of loops) for (const a of loop) if (needs(a)) tryPost(a);
  // 2) 辺ごとに、受ける物の無い区間（柱なしで渡す間口）を測る。長すぎる区間は、下の階の壁の通りの延長で割る
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 300) continue;
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const at = (t: number) => ({ x: a.x + u.x * t, y: a.y + u.y * t });
      const runs = (): [number, number][] => {
        const out: [number, number][] = [];
        let s0: number | null = null;
        const n = Math.ceil(L / 100);
        for (let j = 0; j <= n; j++) {
          const t = (L * j) / n;
          const free = needs(at(t));
          if (free && s0 == null) s0 = t;
          if ((!free || j === n) && s0 != null) {
            out.push([s0, free ? t : t - L / n]);
            s0 = null;
          }
        }
        return out;
      };
      // 壁の通りの延長（辺とほぼ直交する、長さ 900 以上の下の階の壁の芯が、この辺と交わる位置）
      const lines: number[] = [];
      for (const w of lower.walls) {
        const wl = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
        if (wl < 900) continue;
        const v = { x: (w.b.x - w.a.x) / wl, y: (w.b.y - w.a.y) / wl };
        if (Math.abs(v.x * u.x + v.y * u.y) > 0.2) continue;
        const den = u.x * -v.y + u.y * v.x;
        if (Math.abs(den) < 1e-6) continue;
        const t = ((w.a.x - a.x) * -v.y + (w.a.y - a.y) * v.x) / den;
        if (t > 0 && t < L) lines.push(t);
      }
      for (let guard = 0; add && guard < 8; guard++) {
        const long = runs().find(([t0, t1]) => t1 - t0 + 2 * reach > FREE_SPAN_MAX);
        if (!long) break;
        const midT = (long[0] + long[1]) / 2;
        const cand = lines
          .filter((t) => t > long[0] + 1365 && t < long[1] - 1365)
          .sort((p, q) => Math.abs(p - midT) - Math.abs(q - midT))
          .find((t) => tryPost(at(t)));
        if (cand == null) break;
      }
      for (const [t0, t1] of runs()) plan.maxFreeSpan = Math.max(plan.maxFreeSpan, t1 - t0 + 2 * reach);
    }
  }
  return plan;
}

/**
 * 以前の決まり（確かめ用に残す。globalThis.__NO_POST_RULES）: 半間を超える張り出しの角と、辺を 1.5 間ごとに等分した位置に立てる
 */
export function legacyOverhangPosts(lower: Floor, upper: Floor, size = 120): Post[] {
  const pts = overhangPoints(lower, upper).filter((o) => o.depth >= OVERHANG_POST_MIN);
  if (!pts.length || pts.length > 10) return [];
  return suggestOverhangPosts(lower, upper, size).filter((p) => pts.some((o) => o.depth > OVERHANG_POST_WARN + 50 && Math.hypot(o.p.x - p.x, o.p.y - p.y) < 1));
}

/** 読み込み直後に置く張り出しの柱（planOverhangPosts の柱だけ） */
export function autoOverhangPosts(lower: Floor, upper: Floor, ctx: OverhangContext = {}): Post[] {
  return planOverhangPosts(lower, upper, ctx).posts;
}

/** 張り出しの柱について、社内向けのお知らせ（読み取りのお知らせに出す文）。何も言うことが無ければ空 */
export function overhangNotes(lower: Floor, upper: Floor, plan: OverhangPlan): string[] {
  const out: string[] = [];
  const m = (mm: number) => (mm / 1000).toFixed(1);
  if (plan.posts.length) {
    const sizes = [...new Set(plan.posts.map((p) => p.size))].sort((a, b) => a - b).join('・');
    out.push(`${upper.level}階の張り出しの角など、図面に壁も柱の印も無い ${plan.posts.length} か所に、ツールが${lower.level}階の柱（${sizes} 角）を足しました。構造の検討で位置・太さを確認してください（修正画面の「柱」で変更・削除できます）`);
  }
  if (plan.skipped.length) {
    const why = [...new Set(plan.skipped.map((s) => s.why))].join('・');
    out.push(`${upper.level}階の張り出しの足元 ${plan.skipped.length} か所は、${why}に当たるため柱を足していません（要確認: 柱の位置か、梁の持ち出し）`);
  }
  if (plan.maxFreeSpan > FREE_SPAN_NOTE) {
    out.push(`${upper.level}階の張り出しを、${lower.level}階の壁から壁まで約 ${m(plan.maxFreeSpan)} m 柱なしで渡しています（図面に柱の印が無いため）。大梁（鉄骨・集成材）で渡すか柱を立てるか、構造の検討で確認してください`);
  }
  if (plan.doubtful) out.push(`${upper.level}階の外形が${lower.level}階から何か所もはみ出しています。上下階の重ね位置を方眼の「上下階」で確かめてください（柱は足していません）`);
  return out;
}
