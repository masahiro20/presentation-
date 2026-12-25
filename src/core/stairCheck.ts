/**
 * 階段が「上下階をつなぐ 1 本の階段」として成立しているかの確認（読み取りのあと・方眼で直したあとに毎回）。
 *
 * 上下階の階段は同じ 1 本なので、下の階の「昇る階段」と上の階の「降りる階段」は、範囲・形・昇り口がそろっているはず。
 * そろっていない・階段室に階段が無い・昇った先に降り口が無いときは、3D でも階段が立たない（床に穴だけあく・壁に向かって昇る）。
 * そういう階段を「読めた（✓）」と数えないために、食い違いを一覧にして返す。読み取りの点数（上下階）と、
 * 読み込みパネルの「階段」の行がこの結果を使う。
 *
 * 重大（critical）: このままでは階段として成立しない。形を確かめるまでお客様に見せられない
 * 要確認（confirm）: 立つが、上下階で範囲が少し違う。図面と見比べてほしい
 *
 * 1 本ずつの成立も確かめる（上下階がそろっていても、使えない階段は「読めた」と数えない）:
 *  - 寸法（dimension）: 踏面 150 未満・蹴上 230 超・幅 600 未満（建築の検証 buildCheck の重大と同じ線引き）
 *  - 昇り口・降り口（mouth-blocked）: 口のある辺が、壁・外に向いている（見方は住まいの成立チェックと同じ。収納などの部屋に向くのは、そちらの指摘に任せる）
 *  - 1 段目（first-step）: 昇り始める列の 1 段目の前に、人が立てる床が無い（辺のどこかは開いているが、最初の列の前は壁）。
 *    半分ほど開いているときは要確認（階段の前の壁の読みすぎ）
 *  - 降り口（arrival）: 昇り切った最後の段の先が、上の階の床につながっていない（壁・外・吹抜）
 *
 * ここは確かめるだけで、モデルは変えない（合わせられるものは、読み取りの reconcileStairs が先に合わせている）。
 */
import { isMidStair, stairRiseMm } from './midLevels';
import type { BuildingModel, Floor, Room, Stair, Vec2 } from './types';
import { pointInPolygon } from './geometry';
import { effectiveStair, isCornerL, effectiveStepCount, lFlightWidth, mouthSpan, stairFootprint, stairFrame, stairLayout, stairTreadDepth, wrapFlights, type StairPiece } from './stairs';
import { floorName } from './basement';

export type StairFindingKind =
  | 'no-up'
  | 'room-empty'
  | 'no-mate'
  | 'no-below'
  | 'shape-mismatch'
  | 'entry-mismatch'
  | 'range-mismatch'
  | 'dimension'
  | 'mouth-blocked'
  | 'first-step'
  | 'arrival';

export interface StairFinding {
  id: string;
  kind: StairFindingKind;
  severity: 'critical' | 'confirm';
  /** 階（1 = 1 階） */
  level: number;
  /** 対象の階段（階段室だけがあって階段が無いときは無し） */
  stairId?: string;
  /** 何が起きているか（社内向けの 1 行） */
  title: string;
  /** どう確かめる・どう直すか */
  detail: string;
  /** 方眼で示す範囲 */
  rect: Rect;
}

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

const areaOf = (r: Rect) => Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
const interOf = (a: Rect, b: Rect) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
/** 小さいほうに対する重なり（片方がもう片方に納まっていれば 1） */
const overlapMin = (a: Rect, b: Rect) => interOf(a, b) / Math.max(1, Math.min(areaOf(a), areaOf(b)));
const iouOf = (a: Rect, b: Rect) => {
  const i = interOf(a, b);
  return i / Math.max(1, areaOf(a) + areaOf(b) - i);
};
const bboxOfPoly = (r: Room): Rect => {
  const xs = r.polygon.map((p) => p.x);
  const ys = r.polygon.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
};
const rectOf = (s: Stair): Rect => ({ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY });

/**
 * 階段が実際に占める範囲（折り返した先の列が昇り口の側へ伸びる overrun を含む）。
 * 上の階の図は伸びた先まで描くので、上下階の範囲はこの範囲どうしで比べる
 */
export function stairReach(s: Stair): Rect {
  const fp = stairFootprint(s);
  if (!fp.length) return rectOf(s);
  return {
    minX: Math.min(s.minX, ...fp.map((r) => r.minX)),
    minY: Math.min(s.minY, ...fp.map((r) => r.minY)),
    maxX: Math.max(s.maxX, ...fp.map((r) => r.maxX)),
    maxY: Math.max(s.maxY, ...fp.map((r) => r.maxY)),
  };
}

/**
 * 上下階の同じ階段の範囲の食い違い: 辺ごとのずれの最大（mm）と、重なりの割合（IoU）。
 * 範囲は stairReach（折り返した先の列の伸びを含む）で比べる。ずれが半間（455）に届く辺があれば「合っていない」
 * （重なりの割合だけで見ると、長い階段の半間のずれが「合っている」に入る: 1,820 と 1,365 で重なりちょうど 75%）
 */
export function stairRangeGap(a: Stair, b: Stair): { maxEdge: number; iou: number; mismatch: boolean } {
  const ra = stairReach(a);
  const rb = stairReach(b);
  const maxEdge = Math.max(Math.abs(ra.minX - rb.minX), Math.abs(ra.minY - rb.minY), Math.abs(ra.maxX - rb.maxX), Math.abs(ra.maxY - rb.maxY));
  const iou = iouOf(ra, rb);
  return { maxEdge, iou, mismatch: maxEdge >= RANGE_EDGE_TOL };
}
/** 上下階の範囲のずれの許容（mm）。半間 455 のずれは必ず拾い、方眼にそろえる前後の端数（壁厚ぶん）は拾わない */
const RANGE_EDGE_TOL = 400;

const segCross = (a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean => {
  const o = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};
const roomAt = (f: Floor, p: Vec2): Room | null => f.rooms.find((r) => pointInPolygon(p, r.polygon)) ?? null;
/** 人が立ち止まる所ではない部屋（口の先がここなら、階段の向きか範囲の読み違い） */
const NOT_PASSABLE = ['closet', 'storage', 'toilet', 'bath', 'shed'];

/**
 * 辺の上の点 edge から dir の向きへ 400mm 出た先に、人が出られるか。null = 出られる、文字 = ふさいでいるもの（壁・外・部屋の名前）。
 * 壁に戸・開口があれば通れる（tolT = 戸の端からの許容）
 */
function passState(f: Floor, edge: Vec2, dir: Vec2, tolT: number, opts?: { voidBlocks?: boolean }): string | null {
  const p = { x: edge.x + dir.x * 400, y: edge.y + dir.y * 400 };
  const from = { x: edge.x - dir.x * 30, y: edge.y - dir.y * 30 };
  const blocked = f.walls.some((w) => {
    if (!segCross(from, p, w.a, w.b)) return false;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const t = ((edge.x - w.a.x) * (w.b.x - w.a.x) + (edge.y - w.a.y) * (w.b.y - w.a.y)) / L;
    return !f.openings.some((o) => o.wallId === w.id && o.kind !== 'window' && t >= o.t0 - tolT && t <= o.t1 + tolT);
  });
  if (blocked) return '壁';
  const r = roomAt(f, p);
  if (!r) return '外';
  if (NOT_PASSABLE.includes(r.type)) return r.name;
  if (opts?.voidBlocks && r.type === 'void') return r.name || '吹抜';
  return null;
}

/**
 * 階段の口（昇り口・降り口のある辺 entry）が向いている先。null = 人の通れる所に向いている、文字 = ふさいでいるもの。
 * 折り返し・かね折れの階段の口は、辺の一部（片方の段の幅）だけで、残りは手すり壁でふさがっている。
 * 辺の真ん中だけを見ると、口が開いていても「壁に向いている」になるので、辺を 100mm ごとに見て、
 * 人の通れる所（壁が無いか戸・開口があり、先が通れる部屋）が 50cm 以上続けば、口は開いている
 */
export function stairMouthBlock(f: Floor, st: Stair): string | null {
  const dir = st.entry === 'n' ? { x: 0, y: -1 } : st.entry === 's' ? { x: 0, y: 1 } : st.entry === 'e' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const horizEdge = st.entry === 'n' || st.entry === 's';
  // 角の形が読めているかね折れ・端だけ曲がる階段は、辺のうち最初の列（角の升）の幅だけが口
  const [m0, m1] = mouthSpan(st);
  const W = m1 - m0;
  /** 口の辺の上の点（s = 辺の始点からの距離） */
  const edgeAt = (s: number): Vec2 => (horizEdge ? { x: m0 + s, y: st.entry === 'n' ? st.minY : st.maxY } : { x: st.entry === 'e' ? st.maxX : st.minX, y: m0 + s });
  // 辺の真ん中が通れるなら問題なし（戸のそばは少し広めに見る）
  const what = passState(f, edgeAt(W / 2), dir, 300);
  if (!what) return null;
  // 真ん中がふさがっていても、辺の端から 100mm 内側を 100mm ごとに見て、通れる所が 6 点（50cm）以上続けば口は開いている
  let run = 0;
  let best = 0;
  for (let s = 100; s <= W - 100 + 1e-6; s += 100) {
    if (passState(f, edgeAt(s), dir, 50) == null) best = Math.max(best, ++run);
    else run = 0;
  }
  return best >= 6 ? null : what;
}

/**
 * 段 1 枚の縁（side = 'in' 上がる縁・'out' 出ていく縁）の先に、人が立てるか。what: null = 立てる、文字 = ふさいでいるもの。
 * 縁を 100mm ごとに見て、通れる所が 5 点（40cm）以上続けば立てる（段の幅が狭いときは幅の 6 割）。open = 続けて通れる幅（mm）
 */
function treadEdgeOpen(f: Floor, pc: StairPiece, side: 'in' | 'out', opts?: { voidBlocks?: boolean }): { what: string | null; open: number } {
  const d = side === 'in' ? { x: -pc.dir.x || 0, y: -pc.dir.y || 0 } : (pc.out ?? pc.dir);
  const alongX = Math.abs(d.x) > 0.5; // 段を昇る向きが横 → 縁は縦の線
  const W = alongX ? pc.maxY - pc.minY : pc.maxX - pc.minX;
  const at = (s: number): Vec2 => (alongX ? { x: d.x > 0 ? pc.maxX : pc.minX, y: pc.minY + s } : { x: pc.minX + s, y: d.y > 0 ? pc.maxY : pc.minY });
  let run = 0;
  let best = 0;
  let what: string | null = null;
  for (let s = 50; s <= W - 50 + 1e-6; s += 100) {
    const st = passState(f, at(s), d, 50, opts);
    if (st == null) best = Math.max(best, ++run);
    else {
      run = 0;
      what = what ?? st;
    }
  }
  const need = Math.min(5, Math.max(3, Math.floor((W / 100) * 0.6)));
  return { what: best >= need ? null : (what ?? '壁'), open: best * 100 };
}

/**
 * 昇る階段の 1 段目の前に人が立てるか（昇り始める列の前）。null = 立てる。
 * open = 1 段目の縁のうち、人の通れる幅（mm）。半分ほど開いていれば「狭い」（壁の読みすぎが多い）、ほとんど開いていなければ「ふさがっている」
 */
export function stairFirstStepBlock(f: Floor, st: Stair): { what: string; open: number } | null {
  const pieces = stairLayout(st, effectiveStepCount(f.height, st)).pieces;
  const first = pieces.find((q) => q.i === 1);
  if (!first || (first.kind !== 'tread' && !isCornerL(st))) return null;
  const r = treadEdgeOpen(f, first, 'in');
  return r.what ? { what: r.what, open: r.open } : null;
}

/** 昇り切った最後の段の先が、上の階の床につながっているか。null = つながっている、文字 = ふさいでいるもの（壁・外・吹抜） */
export function stairArrivalBlock(f: Floor, upper: Floor, st: Stair): string | null {
  const pieces = stairLayout(st, effectiveStepCount(f.height, st)).pieces;
  const last = pieces.reduce<StairPiece | null>((m, q) => (!m || q.i > m.i ? q : m), null);
  if (!last || (last.kind !== 'tread' && !isCornerL(st))) return null;
  // 上の階の「階段」の部屋の中へ出る（踊り場を階段の区画に含めて読んだ階）のは、床につながっているとみなす。外・壁・吹抜だけを見る
  return treadEdgeOpen(upper, last, 'out', { voidBlocks: true }).what;
}

/** 階段 1 列の幅（建築の検証と同じ測り方） */
function flightWidthOf(s0: Stair): number {
  const s = effectiveStair(s0);
  const { Ls, Lt } = stairFrame(s);
  if (s.kind === 'straight') return Lt;
  const wrap = wrapFlights(s);
  if (wrap) return wrap.fw;
  if (s.kind === 'u') return Lt / 2;
  if (s.kind === 'uOpen') return Math.min(1000, Math.max(910, (Lt - 300) / 2));
  return lFlightWidth(s, Ls, Lt);
}

/** 形の大きな分類（折り返しとコの字は、どちらも同じ側へ戻る階段） */
const family = (k: Stair['kind']): 'straight' | 'l' | 'u' => (k === 'u' || k === 'uOpen' ? 'u' : k);
const FAMILY_LABEL = { straight: '直階段', l: 'かね折れ階段', u: '折り返し階段' } as const;
const SIDE: Record<Stair['entry'], string> = { n: '北（上）', s: '南（下）', e: '東（右）', w: '西（左）' };

const FIX = '方眼の「階段」で、図面と見比べて形・範囲・昇り口を直してください';

export function stairCheck(model: Pick<BuildingModel, 'floors'>): StairFinding[] {
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  const out: StairFinding[] = [];
  // 元の動き（この確認なし）に戻す切り替え
  if (floors.length < 2 || (globalThis as { __NO_STAIR_PAIR_CHECK?: boolean }).__NO_STAIR_PAIR_CHECK) return out;

  for (let i = 0; i < floors.length; i++) {
    const f = floors[i];
    const upper: Floor | undefined = floors[i + 1]?.level === f.level + 1 ? floors[i + 1] : undefined;
    const lower: Floor | undefined = floors[i - 1]?.level === f.level - 1 ? floors[i - 1] : undefined;

    // (1) 上の階があるのに、昇る階段が 1 本も無い
    if (upper && !f.stairs.some((s) => s.goesUp)) {
      const r = f.stairs[0] ? rectOf(f.stairs[0]) : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
      out.push({ id: `sc-${f.level}-noup`, kind: 'no-up', severity: 'critical', level: f.level, title: `${floorName(f.level)}に、${floorName(upper.level)}へ昇る階段が読めていません`, detail: `階段の記号（段の線・UP）が読めていないか、昇り・降りの向きの読み違いです。${FIX}`, rect: r });
    }

    // (2) 「階段」の部屋（階段室）に、階段が 1 本も重なっていない
    for (const rm of f.rooms) {
      if (rm.type !== 'stairs' || rm.area < 1.2) continue;
      const rb = bboxOfPoly(rm);
      if (f.stairs.some((s) => overlapMin(rb, rectOf(s)) >= 0.25)) continue;
      out.push({ id: `sc-${f.level}-${rm.id}-empty`, kind: 'room-empty', severity: 'critical', level: f.level, title: `${floorName(f.level)}の「${rm.name || '階段'}」の部屋に、階段が読めていません`, detail: `階段室はありますが、段の線が階段として読めていません（3D では階段が出ません）。${FIX}`, rect: rb });
    }

    for (const s of f.stairs) {
      const sr = stairReach(s);
      if (!(globalThis as { __NO_STAIR_SELF_CHECK?: boolean }).__NO_STAIR_SELF_CHECK) {
        const where = `${floorName(f.level)}の${s.goesUp ? '昇る' : '降りる'}階段`;
        // (a) 口の向き先（昇る階段は昇り口、降りる階段は降り口）。ここで数えるのは「壁・外」に向いているときだけ。
        // 収納・トイレなどの部屋に向いているのは、部屋の区切りの読み違い（階段の前のホールが隣の収納とひと続きに読めた）でも起きるので、
        // 住まいの成立チェック（社内向けの指摘）に任せ、階段の成立の重大には数えない
        // 部屋が 1 つも読めていない階は、口の先が床かどうかを判断できない（見ない）
        // 途中の高さの床に向く口（途中の床から出る階段・途中の床へ降りた端）は、この階の部屋・壁では見られない
        const midMouth = isMidStair(s) && (s.goesUp ? s.fromMid != null : s.toMid != null);
        const mouthAll = f.rooms.length && !midMouth ? stairMouthBlock(f, s) : null;
        const mouth = mouthAll === '壁' || mouthAll === '外' ? mouthAll : null;
        if (mouth) out.push({ id: `sc-${s.id}-mouth`, kind: 'mouth-blocked', severity: 'critical', level: f.level, stairId: s.id, title: `${where}の${s.goesUp ? '昇り口' : '降り口'}（${SIDE[s.entry]}）が、${mouth}に向いています`, detail: `階段は人の通る所（ホール・廊下・LDK）から上がります。昇る向き（UP・DN・矢印）の読み違いか、階段の前の壁の読みすぎ（手すり・開口を壁と読んだ）です。${FIX}`, rect: sr });
        if (s.goesUp) {
          // (b) 寸法: この階高を、この範囲で昇れるか
          const rise = stairRiseMm(s, f, f.height);
          const n = effectiveStepCount(rise, s);
          const riser = rise / n;
          const tread = stairTreadDepth(s, n);
          const width = flightWidthOf(s);
          const bad = riser > 230.5 ? `蹴上 ${Math.round(riser)}mm（上限 230）` : tread > 0 && tread < 149.5 ? `踏面 ${Math.round(tread)}mm（下限 150）` : width < 600 ? `幅 ${Math.round(width)}mm` : '';
          if (bad) out.push({ id: `sc-${s.id}-dim`, kind: 'dimension', severity: 'critical', level: f.level, stairId: s.id, title: `${where}は、読めた範囲では昇れない寸法です（${bad}）`, detail: `階段の範囲（長さ・幅）か形の読み取りが足りていません。${FIX}`, rect: sr });
          // (c) 1 段目の前に立てるか（口は開いているのに、昇り始める列の前だけふさがっている = 回る向きの読み違い）。
          // 半分ほど（30cm 以上）開いているのは、階段の前の壁を長く読みすぎたことが多いので「要確認」にとどめる
          const first = mouthAll || midMouth || !f.rooms.length ? null : stairFirstStepBlock(f, s);
          if (first) {
            const narrow = first.open >= 300;
            out.push({ id: `sc-${s.id}-first`, kind: 'first-step', severity: narrow ? 'confirm' : 'critical', level: f.level, stairId: s.id, title: narrow ? `${where}の 1 段目の前が、${first.what}で狭くなっています（開いている幅 約${Math.round(first.open / 10)}cm）` : `${where}の 1 段目の前が、${first.what}でふさがっています`, detail: narrow ? `階段の前の壁が、図面より長く読めている可能性があります。方眼で、階段の前の壁の長さを図面と見比べてください` : `昇り始める列（折り返す向き）が逆に読めている可能性があります。方眼の「階段」で、昇り口の辺と折り返す向きを直してください`, rect: sr });
          }
          // (d) 昇り切った先が、上の階の床につながっているか
          const arrive = upper && upper.rooms.length && !bad && !(isMidStair(s) && s.toMid != null) ? stairArrivalBlock(f, upper, s) : null;
          if (arrive) out.push({ id: `sc-${s.id}-arrive`, kind: 'arrival', severity: 'critical', level: f.level, stairId: s.id, title: `${where}を昇り切った先（${floorName(upper!.level)}）が、${arrive}でふさがっています`, detail: `最後の段の先に ${floorName(upper!.level)}の床がありません。階段の形・折り返す向きか、${floorName(upper!.level)}の壁・吹抜の読み取りを確かめてください。${FIX}`, rect: sr });
        }
      }
      // (3) 降りる階段の真下に、下の階の階段が無い
      if (!s.goesUp && lower && !lower.stairs.some((b) => overlapMin(stairReach(b), sr) >= 0.3)) {
        out.push({ id: `sc-${s.id}-nobelow`, kind: 'no-below', severity: 'critical', level: f.level, stairId: s.id, title: `${floorName(f.level)}の降りる階段の下（${floorName(lower.level)}）に、階段が読めていません`, detail: `${floorName(lower.level)}の同じ位置に昇る階段がありません（3D では床に穴だけがあきます）。${FIX}`, rect: sr });
      }
      if (!s.goesUp || !upper) continue;
      // 途中の高さの床につながる階段は、上の階の図の同じ列と組（形・範囲は、1 本を 2 つの列に分けて持つので比べない）
      if (isMidStair(s) && upper.stairs.some((u) => !u.goesUp && u.fromMid === s.fromMid && u.toMid === s.toMid)) continue;
      // (4) 昇る階段の上の階の相手。降りる階段を優先し、無ければ同じ位置の昇る階段（3 階建ての中間の階は 1 本で両方を兼ねることがある）
      const cands = upper.stairs.map((u) => ({ u, ov: overlapMin(sr, stairReach(u)) })).filter((c) => c.ov >= 0.3);
      const mate = cands.filter((c) => !c.u.goesUp).sort((a, b) => b.ov - a.ov)[0] ?? cands.sort((a, b) => b.ov - a.ov)[0];
      if (!mate) {
        out.push({ id: `sc-${s.id}-nomate`, kind: 'no-mate', severity: 'critical', level: f.level, stairId: s.id, title: `${floorName(f.level)}の階段を昇った先（${floorName(upper.level)}）に、降り口が読めていません`, detail: `${floorName(upper.level)}の同じ位置に階段がありません。${floorName(upper.level)}の重ね位置のずれか、階段の読み落としです。${FIX}`, rect: sr });
        continue;
      }
      const u = mate.u;
      const rangeFinding = (): void => {
        const { iou, mismatch } = stairRangeGap(s, u);
        if (!mismatch) return;
        out.push({ id: `sc-${s.id}-range`, kind: 'range-mismatch', severity: iou < 0.5 ? 'critical' : 'confirm', level: f.level, stairId: s.id, title: `${floorName(f.level)}と${floorName(upper.level)}で、同じ階段の範囲が合っていません（重なり ${Math.round(iou * 100)}%）`, detail: `${floorName(f.level)}は ${Math.round(sr.maxX - sr.minX).toLocaleString()} × ${Math.round(sr.maxY - sr.minY).toLocaleString()}、${floorName(upper.level)}は ${Math.round(u.maxX - u.minX).toLocaleString()} × ${Math.round(u.maxY - u.minY).toLocaleString()} と読めています。${FIX}`, rect: sr });
      };
      // 相手が昇る階段（中間の階で 1 本が両方を兼ねる）のときは、形・昇り口は比べられない（上へ行く階段の形かもしれない）。範囲だけ
      if (u.goesUp) {
        rangeFinding();
        continue;
      }
      // (5) 形: 同じ 1 本の階段なのに、形が違う
      if (family(s.kind) !== family(u.kind)) {
        out.push({ id: `sc-${s.id}-shape`, kind: 'shape-mismatch', severity: 'critical', level: f.level, stairId: s.id, title: `${floorName(f.level)}と${floorName(upper.level)}で、同じ階段の形が違って読めています（${floorName(f.level)} ${FAMILY_LABEL[family(s.kind)]}・${floorName(upper.level)} ${FAMILY_LABEL[family(u.kind)]}）`, detail: `上下階の図のどちらかで、段の列を読み落としています。形が決まるまで 3D の階段は図面どおりではありません。${FIX}`, rect: sr });
        continue;
      }
      // (6) 昇り口: 折り返し・コの字は、昇り口と上の階の降り口が同じ辺。
      // 直階段・かね折れは比べない（上の階の階段の entry を「降り口の辺」で持つものと「下の階と同じ辺」で持つものがある）
      const fam = family(s.kind);
      const want = fam === 'u' ? s.entry : null;
      const turnDiffers = fam === 'u' && s.turn != null && u.turn != null && s.turn !== u.turn;
      if ((want && u.entry !== want) || turnDiffers) {
        out.push({ id: `sc-${s.id}-entry`, kind: 'entry-mismatch', severity: 'critical', level: f.level, stairId: s.id, title: `${floorName(f.level)}と${floorName(upper.level)}で、同じ階段の昇り口の向きが合っていません（${floorName(f.level)} ${SIDE[s.entry]}・${floorName(upper.level)} ${SIDE[u.entry]}${turnDiffers ? '・回る向きが逆' : ''}）`, detail: `どちらかの階で、昇る向き（UP・DN・矢印）を読み違えています。${FIX}`, rect: sr });
        continue;
      }
      // (7) 範囲
      rangeFinding();
    }
  }
  // 「昇り切った先がふさがっている」は、上下階で形・昇り口が違う／降り口が読めていないと分かっている階段では、その結果。重ねて出さない
  const rooted = new Set(out.filter((x) => x.kind === 'shape-mismatch' || x.kind === 'entry-mismatch' || x.kind === 'no-mate').map((x) => x.stairId));
  return out.filter((x) => !(x.kind === 'arrival' && rooted.has(x.stairId)));
}

/** 階段の行に出す状態: ok = 成立（✓）、confirm = 要確認、broken = 成立していない */
export function stairStatus(model: Pick<BuildingModel, 'floors'>): { state: 'ok' | 'confirm' | 'broken'; findings: StairFinding[] } {
  const findings = stairCheck(model);
  const state = findings.some((x) => x.severity === 'critical') ? 'broken' : findings.length ? 'confirm' : 'ok';
  return { state, findings };
}

/**
 * 読み取りの注意書きのうち、「その階の図からは読めず、ほかの階の図・文字から補って立てた階段」のもの。
 * 成立していても、図面どおりかは人が確かめる必要があるので、読み込みパネルの「階段」の行は ✓ ではなく「確認」にする
 */
export function stairInferenceNotes(warnings: readonly string[] | undefined): string[] {
  return (warnings ?? []).filter((w) => /階段は、.*として読みました|階段を補いました|階段: .*開口にしました|階段の UP・DN.*合わせて読みました/.test(w));
}

/**
 * 読み込みパネルの「階段」の行（複数階の家）。ok: true = ✓、null = 確認（ℹ）、false = 直す（⚠）。
 * 重大は「直してください」、範囲の少しの違いは「要確認」、成立しているが補って読んだ階段は「確認」
 */
export function stairRow(model: Pick<BuildingModel, 'floors'>, warnings?: readonly string[]): { ok: boolean | null; detail: string; needsFix: boolean } {
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  const per = floors.map((f) => `${floorName(f.level)} ${f.stairs.length}`).join('・');
  if (!floors[0]?.stairs.some((s) => s.goesUp)) return { ok: false, detail: '1階に上り階段が見つかりません（ウォークスルー・吹抜に影響）', needsFix: true };
  const { state, findings } = stairStatus(model);
  const first = findings.find((x) => x.severity === 'critical') ?? findings[0];
  const more = findings.length > 1 ? `（ほか ${findings.length - 1} 件）` : '';
  if (state === 'broken') return { ok: false, detail: `${per} か所。直してください: ${first.title}${more}`, needsFix: true };
  if (state === 'confirm') return { ok: null, detail: `${per} か所。要確認: ${first.title}${more}`, needsFix: true };
  const notes = stairInferenceNotes(warnings);
  if (notes.length) return { ok: null, detail: `${per} か所。確認（図から補って読んだ階段）: ${notes[0]}${notes.length > 1 ? `（ほか ${notes.length - 1} 件）` : ''}`, needsFix: true };
  return { ok: true, detail: `${per} か所`, needsFix: false };
}
