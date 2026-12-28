/**
 * 階段の段割り（平面）。3D・清書平面図・修正画面で同じ計算を使う。
 *
 * 階段は軸平行の矩形で、昇り口の辺（entry）から奥へ進む向きを s、昇る人から見て右向きを t とした
 * 局所座標で段を並べ、矩形の mm 座標に戻す。
 */
import { pointInPolygon } from './geometry';
import { isLinedStair } from './stairFlights';
import type { Stair } from './types';

/** 斜めに振れた階段（Stair.tilt）: 傾きを戻した図の点 → 実際の位置（inverse = 逆） */
export function tiltPoint(s: Pick<Stair, 'minX' | 'minY' | 'maxX' | 'maxY' | 'tilt'>, p: { x: number; y: number }, inverse = false): { x: number; y: number } {
  if (!s.tilt) return { x: p.x, y: p.y };
  const r = ((inverse ? -s.tilt : s.tilt) * Math.PI) / 180;
  const cx = (s.minX + s.maxX) / 2;
  const cy = (s.minY + s.maxY) / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: cx + dx * Math.cos(r) - dy * Math.sin(r), y: cy + dx * Math.sin(r) + dy * Math.cos(r) };
}

/** 階段の四角の、実際の 4 隅（傾きを入れたもの） */
export function stairQuad(s: Pick<Stair, 'minX' | 'minY' | 'maxX' | 'maxY' | 'tilt'>): { x: number; y: number }[] {
  return [
    { x: s.minX, y: s.minY },
    { x: s.maxX, y: s.minY },
    { x: s.maxX, y: s.maxY },
    { x: s.minX, y: s.maxY },
  ].map((p) => tiltPoint(s, p));
}

/** 図（SVG）の回し方。傾きの無い階段は空 */
export function tiltTransform(s: Pick<Stair, 'minX' | 'minY' | 'maxX' | 'maxY' | 'tilt'>): string {
  return s.tilt ? `rotate(${s.tilt} ${(s.minX + s.maxX) / 2} ${(s.minY + s.maxY) / 2})` : '';
}

export interface StairPiece {
  /** tread = 直線の段、landing = 踊り場（四角）、winder = 角の回り段（三角・台形。形は poly） */
  kind: 'tread' | 'landing' | 'winder';
  /** 外形の範囲（回り段は poly を囲む四角） */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** 段の番号（1 = 最初の段。踊り場も 1 段分として数える） */
  i: number;
  /** この段を昇る向き（平面の単位ベクトル） */
  dir: { x: number; y: number };
  /** 回り段の形（平面の多角形 mm）。最初の 2 点が、昇る人がこの段に上がる縁（蹴込みの位置） */
  poly?: { x: number; y: number }[];
  /** 端の角の段（端だけ曲がる階段の、最初・最後の升）を出ていく向き。無ければ dir と同じ */
  out?: { x: number; y: number };
  /**
   * 昇り口の広い段（ひな壇）: この段が床からの台であるときの、台の範囲（平面の矩形。StairLayout.plinths の同じ段の top）。
   * 段そのものの範囲（minX…）は最初の列の幅のまま（歩行線・踏面の計算用）
   */
  wide?: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface StairLayout {
  n: number;
  pieces: StairPiece[];
  /** 折り返し階段の中央の腰壁（平面の矩形） */
  wall?: { minX: number; minY: number; maxX: number; maxY: number };
  /** 中央の腰壁が、上の階の床から腰の高さまで立つ（Stair.midWallUp） */
  wallUp?: boolean;
  /** コの字階段の中央の吹抜（平面の矩形。上下階がつながり、手すりで囲う） */
  well?: { minX: number; minY: number; maxX: number; maxY: number };
  /** 昇り口の広い段（ひな壇）の台。入れ子に重なる（図面の描き方と同じ: どの台も、手前の縁から奥の壁まで） */
  plinths?: StairPlinth[];
  /** 折り返し階段で中央に腰壁を立てない形（先の列が、階段の範囲を越えて伸びる折り返し）: 先の列の両脇は開いていて、手すりが付く */
  innerOpen?: boolean;
}

/** ひな壇の台 1 枚: i 段目の高さの板。top = 板の範囲、base = 板の下の箱の範囲（空いている縁は段鼻の出 20mm ぶん引っ込む） */
export interface StairPlinth {
  i: number;
  top: { minX: number; minY: number; maxX: number; maxY: number };
  base: { minX: number; minY: number; maxX: number; maxY: number };
  /** 図面に引く縁（手前の縁・空いている脇の縁） */
  lines: { a: { x: number; y: number }; b: { x: number; y: number } }[];
}

export const STAIR_KIND_LABEL: Record<Stair['kind'], string> = { straight: '直階段', u: '折り返し階段（中央に腰壁）', uOpen: 'コの字階段（中央が吹抜）', l: 'かね折れ階段' };
/** コの字階段で中央に吹抜を取れる最小の幅（段の幅 910 × 2 ＋ 吹抜 300） */
const U_OPEN_MIN_WIDTH = 2100;

/**
 * コの字階段の「3 方回り」: 幅に余裕がある（奥の列を 400 以上取れる）コの字階段は、
 * 両脇の列（幅 fw）＋ 奥の辺に沿う列 ＋ 2 つの角（踊り場か回り段）で、3 方の壁沿いに回る。
 * 御社の図面のコの字階段はこの形（1.5 間 × 1 間に、左 4 段 → 角 → 奥 4 段 → 角 → 右 4 段）。
 * 以前は「両脇の 2 列＋奥いっぱいの踊り場 1 枚」で、段が脇の 2 列に詰まり、踏面が 150 台になっていた。
 * 戻り値: 列の幅 fw・脇の列の長さ len1・奥の列の長さ len2。3 方回りにできない幅なら null
 */
export function wrapFlights(s: Stair): { fw: number; len1: number; len2: number } | null {
  if (s.kind !== 'uOpen') return null;
  const { Ls, Lt } = stairFrame(s);
  // 図面から奥の列が読めた階段か、幅 2,500 以上（奥いっぱいの踊り場 1 枚にはならない広さ）。
  // それより狭い手描きのコの字は、今までどおり「両脇の 2 列＋奥の踊り場＋中央の細い吹抜」
  if (s.midRun == null && Lt < 2500) return null;
  // 列の幅: 図面の奥の列の長さが分かっていれば、残りを 2 つの角で分ける（5mm 単位）。無ければ 910
  const want = s.midRun != null && s.midRun > 0 ? Math.round((Lt - s.midRun) / 10) * 5 : (s.flightWidth ?? 910);
  const fw = Math.min(Math.max(700, Math.min(1000, want)), (Lt - 400) / 2);
  if (fw < 650 || Ls < 650) return null;
  // 奥行が列の幅ほどしか無い（脇の列を取れない）: 奥の列の両端の角で、直角に出入りする（脇の列の長さ 0）。
  // 御社の図面の「壁沿いの長い直階段の上下の角に回り段」がこの形
  const len1 = Ls - fw < 200 ? 0 : Ls - fw;
  return { fw, len1, len2: Lt - 2 * fw };
}
/**
 * 昇り口の広い段（ひな壇）の段数（0 = 無し）。最初の列の段数 k1 まで（脇の列のあるコの字階段だけ）。
 * 最初の列を全部ひな壇にしてもよい（御社の図面: 4 段とも幅いっぱい、5 段目から回り段）
 */
export const wideStepsOf = (s: Pick<Stair, 'wideSteps'>, k1: number): number => Math.max(0, Math.min(k1, Math.round(s.wideSteps ?? 0) || 0));
/** 角 1 つの段数（1 = 踊り場、2 = 斜めの線 1 本で 2 段、3 = 3 段回り） */
export const cornerStepsOf = (s: Pick<Stair, 'cornerSteps'>): 1 | 2 | 3 => (s.cornerSteps === 2 || s.cornerSteps === 3 ? s.cornerSteps : 1);
export const STAIR_ENTRY_LABEL: Record<Stair['entry'], string> = { n: '北（上）側', s: '南（下）側', e: '東（右）側', w: '西（左）側' };

/**
 * かね折れ階段の 1 列の幅（mm）。図面で列の幅が読めていれば（Stair.flightWidth）その幅、無ければ 1,000 まで。
 * 半間（910）の列の階段を 1,000 で作ると、段の端が隣の壁から 3cm ほどはみ出して見える
 */
export function lFlightWidth(s: Stair, Ls: number, Lt: number): number {
  const base = Math.min(1000, Math.max(Ls, Lt) / 2, Math.min(Ls, Lt));
  // 端だけ曲がる直階段: 範囲の短いほうの辺が、そのまま列の幅（図面から読んだ幅は壁の面までなので、芯までの範囲より少し狭い）
  if (isCornerL(s) && Math.min(Ls, Lt) - (s.flightWidth ?? base) < SHORT_LEG && Math.min(Ls, Lt) <= 1300) return Math.min(Ls, Lt);
  return s.flightWidth != null ? Math.max(600, Math.min(s.flightWidth, Math.min(Ls, Lt))) : base;
}

/**
 * 端だけ曲がる直階段: まっすぐな列の片方の端に、角の升（踊り場か回り段）が 1 つ付いて、そこから横へ出入りする形。
 * かね折れ（l）のうち、図面から角の段数（cornerSteps）が読めているもの。片方の脚の長さが 0 でも、角の升から先は曲がって出入りする
 * （脚の長さだけを見て直階段に戻すと、段が壁に向かって始まり・終わる）。
 * 元の動きに戻す切り替え: globalThis.__NO_END_CORNER_LAYOUT
 */
export const isCornerL = (s: Pick<Stair, 'kind' | 'cornerSteps'>): boolean => s.kind === 'l' && s.cornerSteps != null && !(globalThis as { __NO_END_CORNER_LAYOUT?: boolean }).__NO_END_CORNER_LAYOUT;
/** 角の升だけ（段の無い脚）とみなす、脚の長さの上限（mm） */
const SHORT_LEG = 150;

/** 口（昇り口・降り口）の、辺に沿った範囲。かね折れで角の形が読めている階段は、辺のうち最初の列の幅だけ。ほかは辺いっぱい */
export function mouthSpan(s: Stair): [number, number] {
  const h = s.entry === 'n' || s.entry === 's';
  const [lo, hi] = h ? [s.minX, s.maxX] : [s.minY, s.maxY];
  if (!isCornerL(s)) return [lo, hi];
  const F = stairFrame(s);
  const fw = lFlightWidth(s, F.Ls, F.Lt);
  const low = ((s.turn ?? 'right') === 'right') === (h ? F.r.x : F.r.y) > 0;
  return low ? [lo, lo + fw] : [hi - fw, hi];
}

/** 昇り口の辺から奥へ進む向き・右向き・原点（昇る人の左手側の角） */
export function stairFrame(s: Stair) {
  const W = s.maxX - s.minX;
  const H = s.maxY - s.minY;
  switch (s.entry) {
    case 'n':
      return { u: { x: 0, y: 1 }, r: { x: -1, y: 0 }, o: { x: s.maxX, y: s.minY }, Ls: H, Lt: W };
    case 's':
      return { u: { x: 0, y: -1 }, r: { x: 1, y: 0 }, o: { x: s.minX, y: s.maxY }, Ls: H, Lt: W };
    case 'w':
      return { u: { x: 1, y: 0 }, r: { x: 0, y: 1 }, o: { x: s.minX, y: s.minY }, Ls: W, Lt: H };
    default:
      return { u: { x: -1, y: 0 }, r: { x: 0, y: -1 }, o: { x: s.maxX, y: s.maxY }, Ls: W, Lt: H };
  }
}

/** その階の図に段が描いてある範囲（mm。Stair.drawn）。無ければ全長 */
export function drawnRectOf(s: Stair): { minX: number; minY: number; maxX: number; maxY: number } {
  if (!s.drawn) return { minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY };
  const F = stairFrame(s);
  const at = (sv: number, tv: number) => ({ x: F.o.x + F.u.x * sv * F.Ls + F.r.x * tv * F.Lt, y: F.o.y + F.u.y * sv * F.Ls + F.r.y * tv * F.Lt });
  const a = at(s.drawn.s0, s.drawn.t0);
  const b = at(s.drawn.s1, s.drawn.t1);
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

/**
 * 図面に描く向きでの階段: 折り返しの「降りる階段」の turn は、昇る人から見た向き（上下階で同じ値）。降り始めは先の列なので、列を入れ替える
 * （入れ替えないと、DN の○が昇ってきた最初の列に付く）。切り替え: globalThis.__NO_DN_LANE
 */
export function stairLanesAsDrawn(st: Stair): Stair {
  const down = !st.goesUp && (st.kind === 'u' || st.kind === 'uOpen') && !st.wideSteps && !(globalThis as { __NO_DN_LANE?: boolean }).__NO_DN_LANE;
  return down ? { ...st, turn: (st.turn ?? 'left') === 'left' ? 'right' : 'left' } : st;
}

/**
 * 図面の読み取りで「折り返し・かね折れ」となっていても、幅（昇る向きと直交する寸法）が 1.4m に満たない矩形では
 * 2 列に段を並べられない（1 列 45cm の段になり、人が通れない）。そういう階段は直階段として段を割る
 */
export function effectiveStair(s: Stair): Stair {
  if (s.kind === 'straight' || s.flights || isCornerL(s)) return s;
  const { Lt } = stairFrame(s);
  if (Lt < 1400) return { ...s, kind: 'straight' };
  // コの字（中央が吹抜）は、2 列の段（各 910）と吹抜（300 以上）を取れる幅が要る。狭ければ折り返し（中央は腰壁）
  if (s.kind === 'uOpen' && Lt < U_OPEN_MIN_WIDTH) return { ...s, kind: 'u' };
  return s;
}

/** 段数の目安（階高から。1 段 200mm 前後、最低 10 段） */
/** 段数: 図面に書かれた段数があればそれを、無ければ階高 ÷ 200mm 前後で推定 */
export function stairStepCount(riseMm: number, s?: Pick<Stair, 'steps' | 'look'> | null) {
  // こだわり指定（参考資料）の段数 → 図面に書かれた段数 → 階高からの推定
  const fixed = s?.look?.steps ?? s?.steps;
  if (fixed && fixed >= 6 && fixed <= 30) return fixed;
  return Math.max(10, Math.round(riseMm / 200));
}

/** 踏面の最小寸法 (mm)。段数はこれを下回らない範囲で決める（鉄骨のストリップ階段の標準的な勾配） */
export const MIN_TREAD = 240;
/** 蹴上の上限 (mm)。住宅の法規の上限 230 */
export const MAX_RISER = 230;

/** 矩形（kind・entry を考慮）に踏面 MIN_TREAD で納まる最大の段数 */
export function maxStepsInRect(s0: Stair): number {
  const s = effectiveStair(s0);
  const { Ls, Lt } = stairFrame(s);
  if (s.kind === 'straight') return Math.max(2, Math.floor(Ls / MIN_TREAD));
  const wrap = wrapFlights(s);
  if (wrap) return Math.max(wrap.len1 > 0 ? 5 : 3, 2 * Math.floor(wrap.len1 / MIN_TREAD) + Math.floor(wrap.len2 / MIN_TREAD) + 2 * cornerStepsOf(s));
  if (s.kind === 'u' || s.kind === 'uOpen') {
    const fw = s.kind === 'uOpen' ? Math.min(1000, Math.max(910, (Lt - 300) / 2)) : Lt / 2;
    const land = Math.min(Ls * 0.4, s.kind === 'uOpen' ? fw : Lt / 2);
    const k = Math.floor((Ls - land) / MIN_TREAD);
    return Math.max(3, 2 * k + 1);
  }
  const fw = lFlightWidth(s, Ls, Lt);
  const len1 = Math.max(0, Ls - fw);
  const len2 = Math.max(0, Lt - fw);
  return Math.max(3, Math.floor(len1 / MIN_TREAD) + Math.floor(len2 / MIN_TREAD) + (isCornerL(s) ? cornerStepsOf(s) : 1));
}

/**
 * 実際に使う段数: 図面の段数があればそれ。無ければ階高 ÷ 200 前後を目安に、矩形に踏面 240 で納まる段数まで減らす
 * （蹴上は 230 を超えない範囲）。矩形は延ばさない（以前は昇り口側へ延ばしていて、方眼で奥行を変えても表記が変わらなかった）
 */
export function effectiveStepCount(riseMm: number, s: Stair): number {
  // 図面の段の線から列の並びが読めた階段（途中の床に着く・途中の床から出る階段）: 図の段数そのまま
  if (s.flights) return s.flights.reduce((n, f) => n + f.n, 0) + 1;
  const fixed = s.look?.steps ?? s.steps;
  if (fixed && fixed >= 6 && fixed <= 30) return fixed;
  const n0 = stairStepCount(riseMm);
  const nMin = Math.max(6, Math.ceil(riseMm / MAX_RISER));
  // 直階段で、図面の段の線の間隔（踏面）が読めていれば、図面どおりの段数: 長さ ÷ 間隔 が踏面の数、上がり切りの 1 段を足す。
  // 以前は「踏面 240 以上」で割っていたので、踏面 227.5（910 ÷ 4）で端から端まで描かれた 15 段の階段が 13 段（蹴上 223）になり、
  // 木造チェックに「やや急」と出ていた（事例03 2 階）。
  // 使うのは、範囲が間隔のちょうど整数倍で、その段数で蹴上が上限に納まるときだけ:
  //  - 半端が出る範囲は、段の線の無い所（踊り場・角の回り段）を含んでいる
  //  - 段数が足りない範囲は、直線の段のほかに角の回り段がある（事例04: 直線 8 段＋上下の角に 2 段ずつ = 13 段）
  // どちらも今までどおり階高から決める
  const e = effectiveStair(s);
  if (e.kind === 'straight' && s.treadPitch != null && s.treadPitch >= 180 && s.treadPitch <= 300) {
    const k = stairFrame(e).Ls / s.treadPitch;
    const n = Math.round(k) + 1;
    if (Math.abs(k - Math.round(k)) <= 0.12 && n >= nMin && n <= 22) return n;
  }
  // コの字（3 方回り）で図面の段の間隔が読めていれば、3 つの列の段数（長さ ÷ 間隔）＋角の段数
  const wrap = wrapFlights(e);
  if (wrap && s.treadPitch != null && s.treadPitch >= 180 && s.treadPitch <= 300) {
    const k1 = wrap.len1 / s.treadPitch;
    const k2 = wrap.len2 / s.treadPitch;
    const n = 2 * Math.round(k1) + Math.round(k2) + 2 * cornerStepsOf(s);
    if (Math.abs(k1 - Math.round(k1)) <= 0.15 && Math.abs(k2 - Math.round(k2)) <= 0.15 && n >= nMin && n <= 24) return n;
  }
  // 角の形が読めているかね折れ・端だけ曲がる階段も同じ: 2 つの脚の段数（長さ ÷ 間隔）＋角の段数
  if (isCornerL(s) && s.treadPitch != null && s.treadPitch >= 180 && s.treadPitch <= 300) {
    const { Ls, Lt } = stairFrame(s);
    const fw = lFlightWidth(s, Ls, Lt);
    const ks = [Ls - fw, Lt - fw].map((len) => (len < SHORT_LEG ? 0 : len / s.treadPitch!));
    const n = Math.round(ks[0]) + Math.round(ks[1]) + cornerStepsOf(s);
    if (ks.every((k) => Math.abs(k - Math.round(k)) <= 0.2) && n >= nMin && n <= 22) return n;
  }
  return Math.max(nMin, Math.min(n0, maxStepsInRect(s)));
}

/** 踏面の奥行の目安 (mm): 直線の列の長さ ÷ その列の段数（木造チェック・説明用） */
export function stairTreadDepth(s0: Stair, n: number): number {
  const lay = stairLayout(s0, n);
  let best = Infinity;
  for (const p of lay.pieces) {
    if (p.kind !== 'tread') continue;
    best = Math.min(best, Math.abs(p.dir.x) > 0.5 ? p.maxX - p.minX : p.maxY - p.minY);
  }
  return Number.isFinite(best) ? best : 0;
}

/** 互換のため残す（矩形を延ばさなくなったので、そのまま返す） */
export function stairRunExtended(s0: Stair, _n: number): Stair {
  void _n;
  return effectiveStair(s0);
}

export function stairLayout(s0: Stair, n = 14): StairLayout {
  const s = effectiveStair(s0);
  const F = stairFrame(s);
  const P = (sv: number, tv: number) => ({ x: F.o.x + F.u.x * sv + F.r.x * tv, y: F.o.y + F.u.y * sv + F.r.y * tv });
  const rect = (s0: number, s1: number, t0: number, t1: number) => {
    const a = P(s0, t0);
    const b = P(s1, t1);
    return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
  };
  const pieces: StairPiece[] = [];
  const { Ls, Lt } = F;
  const neg = (v: { x: number; y: number }) => ({ x: -v.x || 0, y: -v.y || 0 });
  if (s.flights) {
    // 図面の列の並びのとおりに置く。上がり切りの 1 段は、着く床の縁なので踏板は無い（pieces は n − 1 枚）
    let i = 0;
    const lined = isLinedStair(s);
    s.flights.forEach((f, k) => {
      if (f.polys) {
        for (const q of f.polys) {
          const ps = q.map(([sv, tv]) => P(sv * Ls, tv * Lt));
          // 進む向き: 上がる縁と直交する、縁から段の中へ向かう向き（縦横に丸める）
          const c = { x: ps.reduce((m, p) => m + p.x, 0) / ps.length, y: ps.reduce((m, p) => m + p.y, 0) / ps.length };
          const e = { x: ps[1].x - ps[0].x, y: ps[1].y - ps[0].y };
          const m = { x: c.x - (ps[0].x + ps[1].x) / 2, y: c.y - (ps[0].y + ps[1].y) / 2 };
          const sg = -e.y * m.x + e.x * m.y >= 0 ? 1 : -1;
          const nx = -e.y * sg;
          const ny = e.x * sg;
          const dir = Math.abs(nx) >= Math.abs(ny) ? { x: Math.sign(nx), y: 0 } : { x: 0, y: Math.sign(ny) };
          pieces.push({ kind: 'winder', minX: Math.min(...ps.map((p) => p.x)), minY: Math.min(...ps.map((p) => p.y)), maxX: Math.max(...ps.map((p) => p.x)), maxY: Math.max(...ps.map((p) => p.y)), i: ++i, dir, poly: ps });
        }
        return;
      }
      if (f.across) {
        const dir = f.t1 >= f.t0 ? F.r : neg(F.r);
        for (let j = 0; j < f.n; j++) pieces.push({ kind: 'tread', ...rect(f.s0 * Ls, f.s1 * Ls, (f.t0 + ((f.t1 - f.t0) * j) / f.n) * Lt, (f.t0 + ((f.t1 - f.t0) * (j + 1)) / f.n) * Lt), i: ++i, dir });
        return;
      }
      const prev = f.landing && k > 0 && !s.flights![k - 1].polys ? pieces[pieces.length - 1]?.dir : undefined;
      for (let j = 0; j < f.n; j++) {
        const at = (q: number) => (f.s0 + ((f.s1 - f.s0) * q) / f.n) * Ls;
        pieces.push({ kind: f.landing ? 'landing' : 'tread', ...rect(at(j), at(j + 1), f.t0 * Lt, f.t1 * Lt), i: ++i, dir: prev ?? (f.s1 >= f.s0 ? F.u : neg(F.u)) });
      }
    });
    // 端が回り段の階段: 最後の段を出ていく向き（最後の縁と直交）
    const z = pieces[pieces.length - 1];
    if (z?.poly) {
      const [p, q] = [z.poly[z.poly.length - 2], z.poly[z.poly.length - 1]];
      const alongX = Math.abs(p.x - q.x) >= Math.abs(p.y - q.y);
      const mid = { x: (z.minX + z.maxX) / 2, y: (z.minY + z.maxY) / 2 };
      const out = alongX ? { x: 0, y: Math.sign((p.y + q.y) / 2 - mid.y) } : { x: Math.sign((p.x + q.x) / 2 - mid.x), y: 0 };
      if (out.x !== z.dir.x || out.y !== z.dir.y) z.out = out;
    }
    const lay: StairLayout = { n: i + 1, pieces };
    if (!lined) return { ...lay, ...(s.flights.some((f) => f.s1 < f.s0) ? { innerOpen: true } : {}) };
    // 折り返しの中央の腰壁・コの字の中央の吹抜は、列の間に
    const runs = s.flights.filter((f) => !f.landing && !f.polys && !f.across);
    if (s.kind === 'u' && runs.length >= 2) {
      const [a, b] = [runs[0], runs[runs.length - 1]];
      const land = Math.max(a.s0, a.s1, b.s0, b.s1) * Ls;
      const from = Math.max(0, Math.min(a.s0, a.s1) * Ls, Math.min(b.s0, b.s1) * Ls);
      const over = Math.min(a.s0, a.s1, b.s0, b.s1) * Ls < -100;
      if (over) return { ...lay, innerOpen: true };
      const tm = ((Math.max(Math.min(a.t0, a.t1), Math.min(b.t0, b.t1)) + Math.min(Math.max(a.t0, a.t1), Math.max(b.t0, b.t1))) / 2) * Lt;
      if (land - from > 200) {
        lay.wall = rect(from, land, tm - 50, tm + 50);
        if (s.midWallUp) lay.wallUp = true;
      }
    } else if (s.kind === 'uOpen' && runs.length >= 2) {
      const [a, b] = [runs[0], runs[runs.length - 1]];
      const [lo, hi] = [Math.min(Math.max(a.t0, a.t1), Math.max(b.t0, b.t1)), Math.max(Math.min(a.t0, a.t1), Math.min(b.t0, b.t1))];
      if (hi - lo > 0.02) lay.well = rect(0, Math.max(a.s0, a.s1, b.s0, b.s1) * Ls, lo * Lt, hi * Lt);
    }
    return lay;
  }
  if (s.kind === 'straight') {
    const st = Ls / n;
    for (let i = 1; i <= n; i++) pieces.push({ kind: 'tread', ...rect(st * (i - 1), st * i, 0, Lt), i, dir: F.u });
    return { n, pieces };
  }
  const wrap = wrapFlights(s);
  if (wrap) {
    // コの字（3 方回り）: 脇の列 A → 角 A → 奥の列 → 角 B → 脇の列 B。昇る人から見て左に回る = 最初の列は右側
    const turn = s.turn ?? 'left';
    const { fw, len1, len2 } = wrap;
    const c = cornerStepsOf(s);
    const A: [number, number] = turn === 'left' ? [Lt - fw, Lt] : [0, fw];
    const B: [number, number] = turn === 'left' ? [0, fw] : [Lt - fw, Lt];
    /** 列の中央寄りの縁（吹抜の側）と、壁の側の縁 */
    const innerA = turn === 'left' ? Lt - fw : fw;
    const outerA = turn === 'left' ? Lt : 0;
    const innerB = turn === 'left' ? fw : Lt - fw;
    const outerB = turn === 'left' ? 0 : Lt;
    // 段の割り振り: 角の分を引いた残りを、列の長さに比例して 3 つの列へ
    const r = Math.max(len1 > 0 ? 3 : 1, n - 2 * c);
    let k2 = len1 > 0 ? Math.max(1, Math.round((r * len2) / (2 * len1 + len2))) : r;
    let k1 = len1 > 0 ? Math.max(1, Math.round((r - k2) / 2)) : 0;
    let k3 = r - k2 - k1;
    if (len1 > 0 && k3 < 1) {
      k3 = 1;
      if (k1 > 1) k1--;
      else if (k2 > 1) k2--;
    }
    const dirMid = turn === 'left' ? neg(F.r) : F.r;
    const poly = (pts: [number, number][], i: number, dir: { x: number; y: number }): StairPiece => {
      const ps = pts.map(([sv, tv]) => P(sv, tv));
      return { kind: 'winder', minX: Math.min(...ps.map((q) => q.x)), minY: Math.min(...ps.map((q) => q.y)), maxX: Math.max(...ps.map((q) => q.x)), maxY: Math.max(...ps.map((q) => q.y)), i, dir, poly: ps };
    };
    /**
     * 角の段: 軸（中央寄りの角）pivot から放射に割る。in0→in1 が上がってくる縁、out0→out1 が出ていく縁、far が壁の角。
     * 多角形の最初の 2 点は、その段に上がる縁
     */
    const corner = (pivot: [number, number], inEdge: [number, number], far: [number, number], outEdge: [number, number], i0: number, dIn: { x: number; y: number }, dOut: { x: number; y: number }) => {
      if (c === 1) {
        const a = P(Math.min(pivot[0], far[0]), Math.min(pivot[1], far[1]));
        const b = P(Math.max(pivot[0], far[0]), Math.max(pivot[1], far[1]));
        pieces.push({ kind: 'landing', minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y), i: i0, dir: dIn });
        return;
      }
      const lerp = (p: [number, number], q: [number, number], t: number): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      if (c === 2) {
        pieces.push(poly([pivot, inEdge, far], i0, dIn));
        pieces.push(poly([pivot, far, outEdge], i0 + 1, dOut));
        return;
      }
      // 3 段回り: 30°・60° の線（壁の辺の上で、角から tan30° = 0.577 の所）
      const q1 = lerp(inEdge, far, Math.tan(Math.PI / 6));
      const q2 = lerp(outEdge, far, Math.tan(Math.PI / 6));
      pieces.push(poly([pivot, inEdge, q1], i0, dIn));
      pieces.push(poly([pivot, q1, far, q2], i0 + 1, dIn));
      pieces.push(poly([pivot, q2, outEdge], i0 + 2, dOut));
    };
    let i = 0;
    const st1 = k1 ? len1 / k1 : 0;
    // 昇り口の広い段（ひな壇）: 最初の w 段は床からの台。図面と同じく、どの台も手前の縁から奥の壁まで（入れ子に重なる）。
    //  - full: どの台も階段室の幅いっぱい（いちばん上の台の上に、回り段・奥の列が載る）
    //  - corner: 1 段目は幅いっぱい、2 段目から上は最初の列の壁から「列の幅＋残りの段数 × 踏面」まで
    //            （手前と脇の 2 方向に下りる、角のひな壇）。最初の列を全部ひな壇にしたときは、奥の帯もいちばん上の台の高さ
    const w = wideStepsOf(s, k1);
    const pyramid = w > 0 && s.wideShape === 'corner';
    const NOSE = 20;
    const plinths: StairPlinth[] = [];
    const seg = (s0: number, t0: number, s1: number, t1: number) => ({ a: P(s0, t0), b: P(s1, t1) });
    for (let k = 1; k <= w; k++) {
      const ext = !pyramid || k === 1 ? Lt : Math.min(Lt, fw + (w - k) * st1);
      const free = ext < Lt - 1;
      // 最初の列の壁（outerA）から ext まで
      const t0 = turn === 'left' ? Lt - ext : 0;
      const t1 = turn === 'left' ? Lt : ext;
      const s0 = st1 * (k - 1);
      const tFree = turn === 'left' ? t0 : t1;
      const lines = [seg(s0, t0, s0, t1)];
      if (free) lines.push(seg(s0, tFree, pyramid && w === k1 ? len1 : Ls, tFree));
      plinths.push({
        i: k,
        top: rect(s0, Ls, t0, t1),
        base: rect(s0 + NOSE, Ls, free && turn === 'left' ? t0 + NOSE : t0, free && turn !== 'left' ? t1 - NOSE : t1),
        lines,
      });
    }
    if (pyramid && w === k1) plinths.push({ i: w, top: rect(len1, Ls, 0, Lt), base: rect(len1 + NOSE, Ls, 0, Lt), lines: [seg(len1, 0, len1, Lt)] });
    for (let j = 1; j <= k1; j++) pieces.push({ kind: 'tread', ...rect(st1 * (j - 1), st1 * j, A[0], A[1]), i: ++i, dir: F.u, ...(j <= w ? { wide: plinths[j - 1].top } : {}) });
    corner([len1, innerA], [len1, outerA], [Ls, outerA], [Ls, innerA], i + 1, F.u, dirMid);
    i += c;
    const st2 = len2 / k2;
    for (let j = 1; j <= k2; j++) {
      const t0 = innerA + (innerB - innerA) * ((j - 1) / k2);
      const t1 = innerA + (innerB - innerA) * (j / k2);
      pieces.push({ kind: 'tread', ...rect(len1, Ls, t0, t1), i: ++i, dir: dirMid });
    }
    void st2;
    corner([len1, innerB], [Ls, innerB], [Ls, outerB], [len1, outerB], i + 1, dirMid, neg(F.u));
    i += c;
    const st3 = k3 ? len1 / k3 : 0;
    for (let j = 1; j <= k3; j++) pieces.push({ kind: 'tread', ...rect(len1 - st3 * (j - 1), len1 - st3 * j, B[0], B[1]), i: ++i, dir: neg(F.u) });
    // 中央の吹抜（脇の列があるときだけ。脇の列が無ければ、列の手前はそのまま廊下・ホール）
    return len1 > 0 ? { n: i, pieces, well: rect(0, len1, Math.min(innerA, innerB), Math.max(innerA, innerB)), ...(plinths.length ? { plinths } : {}) } : { n: i, pieces };
  }
  if (s.kind === 'u' || s.kind === 'uOpen') {
    const turn = s.turn ?? 'left';
    // コの字: 段の幅は 910（残りが中央の吹抜）。折り返し: 幅を 2 等分（中央に腰壁）
    const fw = s.kind === 'uOpen' ? Math.min(1000, Math.max(910, (Lt - 300) / 2)) : Lt / 2;
    // 昇る人から見て左に折り返す = 最初の列は右側
    const first: [number, number] = turn === 'left' ? [Lt - fw, Lt] : [0, fw];
    const second: [number, number] = turn === 'left' ? [0, fw] : [Lt - fw, Lt];
    const land = Math.min(Ls * 0.4, s.kind === 'uOpen' ? fw : Lt / 2);
    const run = Ls - land;
    // 先の列が長い折り返し: 折り返した先の列は、範囲の昇り口の縁を越えて e だけ手前へ伸びる（下の階のホール・LDK の上を渡る）
    const e = s.kind === 'u' ? Math.max(0, Math.min(2000, s.overrun ?? 0)) : 0;
    // 段の割り振りは列の長さに比例（同じ長さなら半分ずつ）
    const n1 = e > 0 ? Math.max(2, Math.min(n - 3, Math.round(((n - 1) * run) / (2 * run + e)))) : Math.floor(n / 2);
    const n2 = n - n1 - 1;
    const st1 = run / n1;
    const st2 = (run + e) / Math.max(1, n2);
    for (let i = 1; i <= n1; i++) pieces.push({ kind: 'tread', ...rect(st1 * (i - 1), st1 * i, first[0], first[1]), i, dir: F.u });
    pieces.push({ kind: 'landing', ...rect(run, Ls, 0, Lt), i: n1 + 1, dir: F.u });
    for (let j = 1; j <= n2; j++) pieces.push({ kind: 'tread', ...rect(run - st2 * (j - 1), run - st2 * j, second[0], second[1]), i: n1 + 1 + j, dir: neg(F.u) });
    if (s.kind === 'uOpen') return { n, pieces, well: rect(0, run, fw, Lt - fw) };
    if (e > 0) return { n, pieces, innerOpen: true };
    return { n, pieces, wall: rect(0, run, Lt / 2 - 50, Lt / 2 + 50) };
  }
  // かね折れ: 最初の列は矩形の片側の帯、角で踊り場、奥の辺に沿って曲がる
  const turn = s.turn ?? 'right';
  const fw = lFlightWidth(s, Ls, Lt);
  const strip: [number, number] = turn === 'right' ? [0, fw] : [Lt - fw, Lt];
  const len1 = Math.max(0, Ls - fw);
  const len2 = Math.max(0, Lt - fw);
  if (isCornerL(s)) {
    // 角の形が読めているかね折れ: 列 → 角（踊り場 1 枚か回り段 2〜3 枚）→ 列。片方の脚が角の升だけ（端だけ曲がる直階段）でもよい
    const c = cornerStepsOf(s);
    const m = Math.max(1, n - c);
    const k1 = len1 < SHORT_LEG ? 0 : len2 < SHORT_LEG ? m : Math.max(1, Math.min(m - 1, Math.round((m * len1) / (len1 + len2))));
    const k2 = len2 < SHORT_LEG ? 0 : Math.max(1, m - k1);
    const inner = turn === 'right' ? fw : Lt - fw;
    const outer = turn === 'right' ? 0 : Lt;
    const far = turn === 'right' ? Lt : 0;
    const s1 = k1 ? len1 : 0;
    const dOut = turn === 'right' ? F.r : neg(F.r);
    let i = 0;
    for (let j = 1; j <= k1; j++) pieces.push({ kind: 'tread', ...rect((s1 * (j - 1)) / k1, (s1 * j) / k1, strip[0], strip[1]), i: ++i, dir: F.u });
    // 角の升。軸 = 曲がる内側の角。多角形の最初の 2 点は、その段に上がる縁。先の列が無いときは、升の縁がそのまま降り口
    const tOut = k2 ? inner : far;
    const add = (pts: [number, number][], dir: { x: number; y: number }, last: boolean) => {
      const ps = pts.map(([sv, tv]) => P(sv, tv));
      pieces.push({ kind: 'winder', minX: Math.min(...ps.map((q) => q.x)), minY: Math.min(...ps.map((q) => q.y)), maxX: Math.max(...ps.map((q) => q.x)), maxY: Math.max(...ps.map((q) => q.y)), i: ++i, dir, poly: ps, ...(last && dir !== dOut ? { out: dOut } : {}) });
    };
    const V: [number, number] = [s1, tOut];
    const I: [number, number] = [s1, outer];
    const C: [number, number] = [Ls, outer];
    const O: [number, number] = [Ls, tOut];
    const lerp = (p: [number, number], q: [number, number], t: number): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    if (c === 1) add([V, I, C, O], F.u, true);
    else if (c === 2) {
      add([V, I, C], F.u, false);
      add([V, C, O], dOut, true);
    } else {
      const q1 = lerp(I, C, Math.tan(Math.PI / 6));
      const q2 = lerp(O, C, Math.tan(Math.PI / 6));
      add([V, I, q1], F.u, false);
      add([V, q1, C, q2], F.u, false);
      add([V, q2, O], dOut, true);
    }
    for (let j = 1; j <= k2; j++) {
      const at = (q: number) => inner + ((far - inner) * q) / k2;
      pieces.push({ kind: 'tread', ...rect(s1, Ls, at(j - 1), at(j)), i: ++i, dir: dOut });
    }
    return { n: i, pieces };
  }
  const n1 = len2 <= 1 ? n - 1 : Math.max(1, Math.min(n - 2, Math.round(((n - 1) * len1) / Math.max(1, len1 + len2))));
  const n2 = n - 1 - n1;
  const st1 = len1 / Math.max(1, n1);
  for (let i = 1; i <= n1; i++) pieces.push({ kind: 'tread', ...rect(st1 * (i - 1), st1 * i, strip[0], strip[1]), i, dir: F.u });
  pieces.push({ kind: 'landing', ...rect(len1, Ls, strip[0], strip[1]), i: n1 + 1, dir: F.u });
  const st2 = len2 / Math.max(1, n2);
  const dir2 = turn === 'right' ? F.r : neg(F.r);
  for (let j = 1; j <= n2; j++) {
    const t0 = turn === 'right' ? fw + st2 * (j - 1) : Lt - fw - st2 * (j - 1);
    const t1 = turn === 'right' ? fw + st2 * j : Lt - fw - st2 * j;
    pieces.push({ kind: 'tread', ...rect(len1, Ls, t0, t1), i: n1 + 1 + j, dir: dir2 });
  }
  return { n, pieces };
}

/**
 * 階段が実際に占める範囲（上の階の床にあける穴）。直階段・折り返しは矩形そのもの。
 * かね折れは L 字なので、最初の列の帯と、奥の辺に沿う帯の 2 つ（矩形の残りの角は上の階の床が残る）
 */
export function stairFootprint(s0: Stair): { minX: number; minY: number; maxX: number; maxY: number }[] {
  const s = effectiveStair(s0);
  const F = stairFrame(s);
  const { Ls, Lt } = F;
  const P = (sv: number, tv: number) => ({ x: F.o.x + F.u.x * sv + F.r.x * tv, y: F.o.y + F.u.y * sv + F.r.y * tv });
  const rect = (a0: number, a1: number, t0: number, t1: number) => {
    const a = P(a0, t0);
    const b = P(a1, t1);
    return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
  };
  if (s.flights && !isLinedStair(s)) return s.flights.map((f) => rect(Math.min(f.s0, f.s1) * Ls, Math.max(f.s0, f.s1) * Ls, f.t0 * Lt, f.t1 * Lt));
  if (s.kind !== 'l') {
    // 先の列が、階段の範囲の途中で上の階に着く折り返し（図の段の線がそこで終わる）: その先は上の階の床
    const arrive = s.kind === 'u' ? s.flights?.[s.flights.length - 1] : undefined;
    if (arrive && arrive.s1 * Ls > 300) {
      const first = s.flights![0];
      return [rect(0, Ls, first.t0 * Lt, first.t1 * Lt), rect(arrive.s1 * Ls, Ls, arrive.t0 * Lt, arrive.t1 * Lt)];
    }
    const out = [{ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY }];
    // 先の列が範囲を越えて伸びる折り返し: 伸びた分（先の列の幅）も、上の階の床の穴
    if (s.kind === 'u' && (s.overrun ?? 0) > 0) {
      const second: [number, number] = (s.turn ?? 'left') === 'left' ? [0, Lt / 2] : [Lt / 2, Lt];
      out.push(rect(-Math.min(2000, s.overrun!), 0, second[0], second[1]));
    }
    return out;
  }
  const fw = lFlightWidth(s, Ls, Lt);
  const strip: [number, number] = (s.turn ?? 'right') === 'right' ? [0, fw] : [Lt - fw, Lt];
  return [rect(0, Ls, strip[0], strip[1]), rect(Math.max(0, Ls - fw), Ls, 0, Lt)];
}

// ---------------------------------------------------------------------------
// 平面図の階段の表記（ARCHITREND などの CAD の描き方に寄せる）
// ---------------------------------------------------------------------------

export interface StairDrawing {
  /** 段鼻（蹴上）の線: 段ごとに段の幅いっぱい。above = 切断線より上（破線で描く） */
  risers: { a: { x: number; y: number }; b: { x: number; y: number }; above: boolean }[];
  /** 外形（側桁・踊り場の縁）。破線区間は切断線より上 */
  edges: { a: { x: number; y: number }; b: { x: number; y: number }; above: boolean }[];
  /** 歩行線（SVG の path d。昇り口から昇る向きへ） */
  walkPath: string;
  /** 昇り口の○ */
  start: { x: number; y: number };
  /** 矢じり（3 点）と、UP/DN の文字の位置・角度 */
  arrow: { x: number; y: number }[];
  label: { x: number; y: number; angle: number; text: string };
  /** 切断線（ジグザグの折れ線。上階へ昇る階段だけ） */
  cut?: { x: number; y: number }[];
  /** 中央の腰壁（折り返し）／吹抜（コの字） */
  wall?: { minX: number; minY: number; maxX: number; maxY: number };
  well?: { minX: number; minY: number; maxX: number; maxY: number };
}

/** 切断線の入る段（床から 1,400 ほど）の番号（pieces の添字） */
const cutPieceAt = (count: number, riser: number): number => Math.min(count - 1, Math.max(2, Math.ceil(1400 / riser)));
/** 切断線の入る段: 元の図面の切断線の位置が読めていれば（Stair.drawn）その段、無ければ床から 1,400 ほどの段 */
function cutPieceOf(st: Stair, pieces: StairPiece[], riser: number): number {
  const byHeight = cutPieceAt(pieces.length, riser);
  if (!st.drawn) return byHeight;
  const r = drawnRectOf(st);
  let k = -1;
  while (k + 1 < pieces.length) {
    const p = pieces[k + 1];
    const c = { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 };
    if (c.x < r.minX - 1 || c.x > r.maxX + 1 || c.y < r.minY - 1 || c.y > r.maxY + 1) break;
    k++;
  }
  return k >= 1 && k < pieces.length - 1 ? k : byHeight;
}

export interface StairArrival {
  /** 見えている段の線（実線） */
  lines: { a: { x: number; y: number }; b: { x: number; y: number } }[];
  walkPath: string;
  start: { x: number; y: number };
  arrow: { x: number; y: number }[];
  label: { x: number; y: number; angle: number; text: string };
  /** 同じ所に重なる「昇る階段」の、切断線までの歩行線と矢じり（重ならなければ無い） */
  up?: { stair: Stair; walkPath: string; arrow: { x: number; y: number }[] };
  /** この点は、見えている段の上か（昇る階段の、切断線より上の破線を省く所） */
  covers: (p: { x: number; y: number }) => boolean;
}

/** 段の中央を順にたどる歩行線と矢じり（着く側の端で止める） */
function walkAlong(ps: StairPiece[], sign: 1 | -1): { walkPath: string; start: { x: number; y: number }; arrow: { x: number; y: number }[] } {
  const c = ps.map((p) => (p.poly?.length ? { x: p.poly.reduce((a, q) => a + q.x, 0) / p.poly.length, y: p.poly.reduce((a, q) => a + q.y, 0) / p.poly.length } : { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 }));
  const z = ps[ps.length - 1];
  const d = { x: z.dir.x * sign, y: z.dir.y * sign };
  const half = Math.abs(d.x) > 0.5 ? (z.maxX - z.minX) / 2 : (z.maxY - z.minY) / 2;
  const e = c[c.length - 1];
  const tip = z.kind === 'tread' ? { x: e.x + d.x * (half - 20), y: e.y + d.y * (half - 20) } : e;
  // 踊り場では、前後の列の中心線が交わる直角の折れにする（段の重心を結ぶと斜めになる）
  const pts: { x: number; y: number }[] = [];
  ps.forEach((p, k) => {
    const a = c[k - 1];
    const b = c[k + 1];
    if (p.kind === 'winder') {
      // 回り段の升: 前後の列の中心線が交わる角で 1 回だけ曲がる
      const i = ps.slice(0, k).map((q) => q.kind).lastIndexOf('tread');
      const j = ps.findIndex((q, m) => m > k && q.kind === 'tread');
      if (i >= 0 && j > 0 && Math.abs(ps[i].dir.x) !== Math.abs(ps[j].dir.x)) {
        if (i === k - 1) pts.push(Math.abs(ps[i].dir.x) > 0.5 ? { x: c[j].x, y: c[i].y } : { x: c[i].x, y: c[j].y });
        return;
      }
    }
    if (p.kind !== 'landing' || !a || !b) return void pts.push(c[k]);
    const h = Math.abs(p.dir.x) > 0.5;
    const back = Math.abs((h ? a.y : a.x) - (h ? b.y : b.x)) > 300 && Math.abs(ps[k - 1].dir.x) === Math.abs(ps[k + 1].dir.x);
    if (back) pts.push(h ? { x: c[k].x, y: a.y } : { x: a.x, y: c[k].y }, h ? { x: c[k].x, y: b.y } : { x: b.x, y: c[k].y });
    else pts.push(Math.abs(ps[k - 1].dir.x) > 0.5 ? { x: b.x, y: a.y } : { x: a.x, y: b.y });
  });
  const last = pts[pts.length - 2] ?? e;
  const l = Math.hypot(tip.x - last.x, tip.y - last.y);
  const u = z.kind === 'tread' || l < 1 ? d : { x: (tip.x - last.x) / l, y: (tip.y - last.y) / l };
  pts[pts.length - 1] = { x: tip.x - u.x * 110, y: tip.y - u.y * 110 };
  return {
    walkPath: `M${pts.map((q) => `${q.x.toFixed(0)} ${q.y.toFixed(0)}`).join(' L')}`,
    start: c[0],
    arrow: [tip, { x: tip.x - u.x * 180 - u.y * 70, y: tip.y - u.y * 180 + u.x * 70 }, { x: tip.x - u.x * 180 + u.y * 70, y: tip.y - u.y * 180 - u.x * 70 }],
  };
}

/**
 * 途中の階に、下の階から昇ってくる階段の見えがかり。
 * 3 階建ての途中の階では、同じ階段室に「上への階段」と「下からの階段」が重なる。読み取りは階段室ごとに上への階段だけを持つことが多く、
 * 清書の平面図には、下から着く階段が出ていなかった。CAD の表記と同じく、着く段から降りる向きに、上への階段の（切断線より下の）段に
 * 隠れる手前までを実線で描く。上への階段の、切断線より先（破線）は、下から見えている段に譲る。
 * @param from 下の階の、昇る階段  @param ups この階の、昇る階段  @param rise 蹴上の合計（下の階・この階）
 */
export function stairArrival(from: Stair, rise: number, ups: Stair[], riseUp: number): StairArrival | null {
  if (from.tilt) return null;
  const n = effectiveStepCount(rise, from);
  const ps = stairLayout(from, n).pieces;
  // 長さが足りない直階段（床の段差の数段）は、上の階までは届かない: 踏面 150 に満たない割り付けになる
  if (effectiveStair(from).kind === 'straight' && !from.flights && stairFrame(from).Ls / n < 150) return null;
  const inside = (p: { x: number; y: number }, b: StairPiece) => (b.poly ? pointInPolygon(p, b.poly) : p.x > b.minX - 5 && p.x < b.maxX + 5 && p.y > b.minY - 5 && p.y < b.maxY + 5);
  const over = ups
    .filter((u) => !u.tilt)
    .map((u) => {
      const m = effectiveStepCount(riseUp, u);
      const q = stairLayout(u, m).pieces;
      return { u, low: q.slice(0, cutPieceOf(u, q, riseUp / Math.max(1, m)) + 1) };
    });
  const mid = (p: StairPiece) => (p.poly ? { x: p.poly.reduce((a, q) => a + q.x, 0) / p.poly.length, y: p.poly.reduce((a, q) => a + q.y, 0) / p.poly.length } : { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 });
  const seen: StairPiece[] = [];
  for (let k = ps.length - 1; k >= 0; k--) {
    const c = mid(ps[k]);
    if (over.some((o) => o.low.some((b) => inside(c, b)))) break;
    seen.push(ps[k]);
  }
  if (seen.length < 2) return null;
  const lines: StairArrival['lines'] = [];
  for (const p of seen) {
    const ring = p.poly ?? [{ x: p.minX, y: p.minY }, { x: p.maxX, y: p.minY }, { x: p.maxX, y: p.maxY }, { x: p.minX, y: p.maxY }];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const same = (q: { x: number; y: number }, r: { x: number; y: number }) => Math.hypot(q.x - r.x, q.y - r.y) < 2;
      if (!lines.some((l) => (same(l.a, a) && same(l.b, b)) || (same(l.a, b) && same(l.b, a)))) lines.push({ a, b });
    });
  }
  const covers = (p: { x: number; y: number }) => seen.some((b) => inside(p, b));
  const w = walkAlong(seen, -1);
  const d0 = { x: -seen[0].dir.x, y: -seen[0].dir.y };
  const angle = Math.abs(d0.x) > 0.5 ? 0 : -90;
  const label = { x: w.start.x - d0.y * 230 + d0.x * 60, y: w.start.y + d0.x * 230 + d0.y * 60, angle, text: `DN ${n}` };
  // 破線を譲った昇る階段は、歩行線も切断線で止める
  const hit = over.find((o) => stairLayout(o.u, effectiveStepCount(riseUp, o.u)).pieces.slice(o.low.length).some((p) => covers(mid(p))));
  return { lines, ...w, label, covers, ...(hit ? { up: { stair: hit.u, ...walkAlong(hit.low, 1) } } : {}) };
}

/**
 * 階段の表記を作る。
 *  - 段鼻は段の幅の線、側桁は外形の線。歩行線は段の中央（踏板の幅の中心）を通り、踊り場では丸く回る
 *  - 上階へ昇る階段は、元の図面の切断線の段（読めていなければ床から 1,400 ほどの段）で切断線（ジグザグ）を入れ、その上の段は破線
 *  - 昇り口に○、終わりに矢じり。UP／DN と段数
 */
export function stairDrawing(st: Stair, riseMm: number, opts: { cut?: boolean } = {}): StairDrawing {
  const n = effectiveStepCount(riseMm, st);
  const lay = stairLayout(stairLanesAsDrawn(st), n);
  const pieces = lay.pieces;
  const cutAt = opts.cut !== false && st.goesUp ? cutPieceOf(st, pieces, riseMm / Math.max(1, n)) : -1;
  const ctr = (p: { minX: number; minY: number; maxX: number; maxY: number; poly?: { x: number; y: number }[] }) =>
    p.poly?.length ? { x: p.poly.reduce((a, q) => a + q.x, 0) / p.poly.length, y: p.poly.reduce((a, q) => a + q.y, 0) / p.poly.length } : { x: (p.minX + p.maxX) / 2, y: (p.minY + p.maxY) / 2 };
  const risers: StairDrawing['risers'] = [];
  const edges: StairDrawing['edges'] = [];
  pieces.forEach((p, k) => {
    const above = cutAt >= 0 && k > cutAt;
    const d = p.dir;
    if (p.poly && p.poly.length >= 3) {
      // 回り段: 上がる縁（最初の 2 点）が段鼻の線。残りの辺は外形（軸から出る放射の辺は、次の段の段鼻として描かれる）
      risers.push({ a: p.poly[0], b: p.poly[1], above });
      for (let q = 1; q + 1 < p.poly.length; q++) edges.push({ a: p.poly[q], b: p.poly[q + 1], above });
      return;
    }
    // 段鼻: 段の「昇った先」の辺（dir と直交）。踊り場は 4 辺とも外形
    const horiz = Math.abs(d.x) > 0.5;
    if (p.kind === 'tread') {
      // 昇り口の広い段（ひな壇）は、台の縁を別に引く（下の plinths）
      if (p.wide) return;
      const front = horiz ? (d.x > 0 ? p.maxX : p.minX) : d.y > 0 ? p.maxY : p.minY;
      risers.push(horiz ? { a: { x: front, y: p.minY }, b: { x: front, y: p.maxY }, above } : { a: { x: p.minX, y: front }, b: { x: p.maxX, y: front }, above });
      // 最初の段（ひな壇のすぐ先の段も）は、その段に上がる線も
      if (k === 0 || pieces[k - 1].wide) {
        const back = horiz ? (d.x > 0 ? p.minX : p.maxX) : d.y > 0 ? p.minY : p.maxY;
        risers.push(horiz ? { a: { x: back, y: p.minY }, b: { x: back, y: p.maxY }, above } : { a: { x: p.minX, y: back }, b: { x: p.maxX, y: back }, above });
      }
      // 側桁（段の両脇）
      if (horiz) {
        edges.push({ a: { x: p.minX, y: p.minY }, b: { x: p.maxX, y: p.minY }, above }, { a: { x: p.minX, y: p.maxY }, b: { x: p.maxX, y: p.maxY }, above });
      } else {
        edges.push({ a: { x: p.minX, y: p.minY }, b: { x: p.minX, y: p.maxY }, above }, { a: { x: p.maxX, y: p.minY }, b: { x: p.maxX, y: p.maxY }, above });
      }
    } else {
      edges.push(
        { a: { x: p.minX, y: p.minY }, b: { x: p.maxX, y: p.minY }, above },
        { a: { x: p.maxX, y: p.minY }, b: { x: p.maxX, y: p.maxY }, above },
        { a: { x: p.maxX, y: p.maxY }, b: { x: p.minX, y: p.maxY }, above },
        { a: { x: p.minX, y: p.maxY }, b: { x: p.minX, y: p.minY }, above },
      );
    }
  });
  // 昇り口の広い段（ひな壇）: 台の手前の縁と、空いている脇の縁（切断線より下なので実線）
  for (const pl of lay.plinths ?? []) for (const ln of pl.lines) risers.push({ a: ln.a, b: ln.b, above: false });
  // 歩行線
  let walkPath = '';
  const treads = pieces.map((p, k) => ({ p, k, c: ctr(p) }));
  const sameDir = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  let prev: { x: number; y: number } | null = null;
  /** 回り段で始まる・終わる階段の、昇り口（角の升に入る縁の中央）と降り口（出る縁の中央） */
  let startPt: { x: number; y: number } | null = null;
  let endPt: { x: number; y: number } | null = null;
  const mid2 = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  for (let k = 0; k < treads.length; k++) {
    const t = treads[k];
    if (t.p.kind === 'landing') {
      const nxt = treads[k + 1];
      if (!nxt || !prev) continue;
      const d1 = t.p.dir;
      const ext = Math.abs(d1.x) > 0.5 ? t.p.maxX - t.p.minX : t.p.maxY - t.p.minY;
      if (sameDir({ x: -d1.x, y: -d1.y }, nxt.p.dir)) {
        // 折り返し: 踊り場の奥へ少し進んでから半円で回る
        const adv = Math.max(0, ext * 0.5 - Math.hypot(nxt.c.x - prev.x, nxt.c.y - prev.y) / 2);
        const p1 = { x: prev.x + d1.x * adv, y: prev.y + d1.y * adv };
        const p2 = { x: nxt.c.x + d1.x * adv, y: nxt.c.y + d1.y * adv };
        const r = Math.hypot(p2.x - p1.x, p2.y - p1.y) / 2;
        const sweep = d1.x * (p2.y - p1.y) - d1.y * (p2.x - p1.x) > 0 ? 1 : 0;
        walkPath += ` L${p1.x.toFixed(0)} ${p1.y.toFixed(0)} A${r.toFixed(0)} ${r.toFixed(0)} 0 0 ${sweep} ${p2.x.toFixed(0)} ${p2.y.toFixed(0)} L${nxt.c.x.toFixed(0)} ${nxt.c.y.toFixed(0)}`;
      } else {
        // かね折れ: 踊り場の中心を制御点に 1/4 円のように曲がる
        walkPath += ` Q${t.c.x.toFixed(0)} ${t.c.y.toFixed(0)} ${nxt.c.x.toFixed(0)} ${nxt.c.y.toFixed(0)}`;
      }
      prev = nxt.c;
      k++;
      continue;
    }
    if (t.p.kind === 'winder' && t.p.poly) {
      // 回り段の角: 手前の列の中心線から先の列の中心線へ、角で 1/4 円に回る（段の重心を結ぶと角がふくらんで見える）。
      // 階段が回り段で始まる・終わるときは、角の升に入る縁・出る縁の中央から
      let e = k;
      while (e + 1 < treads.length && treads[e + 1].p.kind === 'winder') e++;
      const nxt = treads[e + 1];
      const lp = treads[e].p.poly ?? t.p.poly;
      const inPt: { x: number; y: number } = prev ?? mid2(t.p.poly[0], t.p.poly[1]);
      const outPt = nxt ? nxt.c : mid2(lp[0], lp[lp.length - 1]);
      const d1 = k > 0 ? treads[k - 1].p.dir : t.p.dir;
      const d2 = nxt ? nxt.p.dir : (treads[e].p.out ?? treads[e].p.dir);
      const det = d1.x * d2.y - d1.y * d2.x;
      if (Math.abs(det) > 0.5) {
        const rx = outPt.x - inPt.x;
        const ry = outPt.y - inPt.y;
        const a = (rx * d2.y - ry * d2.x) / det;
        const b = (d1.y * rx - d1.x * ry) / det;
        // ○ と矢じりの分だけ、まっすぐな所を残す
        const r = Math.min(a - (prev ? 0 : 80), -b - (nxt ? 0 : 170));
        if (r > 60) {
          const corner = { x: inPt.x + d1.x * a, y: inPt.y + d1.y * a };
          const p1 = { x: corner.x - d1.x * r, y: corner.y - d1.y * r };
          const p2 = { x: corner.x + d2.x * r, y: corner.y + d2.y * r };
          if (!prev) {
            walkPath = `M${inPt.x.toFixed(0)} ${inPt.y.toFixed(0)}`;
            startPt = inPt;
          }
          walkPath += ` L${p1.x.toFixed(0)} ${p1.y.toFixed(0)} A${r.toFixed(0)} ${r.toFixed(0)} 0 0 ${det > 0 ? 1 : 0} ${p2.x.toFixed(0)} ${p2.y.toFixed(0)}`;
          prev = p2;
          if (!nxt) endPt = outPt;
          k = e;
          continue;
        }
      }
    }
    walkPath += prev ? ` L${t.c.x.toFixed(0)} ${t.c.y.toFixed(0)}` : `M${t.c.x.toFixed(0)} ${t.c.y.toFixed(0)}`;
    prev = t.c;
  }
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  const c0 = startPt ?? ctr(first);
  const c1 = ctr(last);
  const dl = last.out ?? last.dir;
  // 矢じりは最後の段の先端（段鼻）まで伸ばす
  const lastFront = Math.abs(dl.x) > 0.5 ? Math.abs((dl.x > 0 ? last.maxX : last.minX) - c1.x) : Math.abs((dl.y > 0 ? last.maxY : last.minY) - c1.y);
  const tipLen = Math.max(120, lastFront - 20);
  const tip = endPt ? { x: endPt.x - dl.x * 20, y: endPt.y - dl.y * 20 } : { x: c1.x + dl.x * tipLen, y: c1.y + dl.y * tipLen };
  const aw = 70;
  const al = 180;
  const arrow = [tip, { x: tip.x - dl.x * al - dl.y * aw, y: tip.y - dl.y * al + dl.x * aw }, { x: tip.x - dl.x * al + dl.y * aw, y: tip.y - dl.y * al - dl.x * aw }];
  walkPath += ` L${(tip.x - dl.x * al * 0.6).toFixed(0)} ${(tip.y - dl.y * al * 0.6).toFixed(0)}`;
  const d0 = first.dir;
  let angle = (Math.atan2(d0.y, d0.x) * 180) / Math.PI;
  // 文字は左→右か下→上に読める向きに
  if (angle > 90) angle -= 180;
  else if (angle <= -90) angle += 180;
  if (angle === 90) angle = -90;
  // UP／DN と段数は昇り口の○の脇（段の幅の中で、歩行線の右側）に、段の向きに沿って
  const perp = { x: -d0.y, y: d0.x };
  const lead = startPt ? 240 : 60;
  const label = { x: c0.x + perp.x * 230 + d0.x * lead, y: c0.y + perp.y * 230 + d0.y * lead, angle, text: `${st.goesUp ? 'UP' : 'DN'} ${n}` };
  let cut: StairDrawing['cut'];
  if (cutAt >= 0 && pieces[cutAt]) {
    const p = pieces[cutAt];
    const d = p.dir;
    const px = { x: -d.y, y: d.x };
    const c = ctr(p);
    const halfW = Math.abs(px.x) > 0.5 ? (p.maxX - p.minX) / 2 : (p.maxY - p.minY) / 2;
    const halfD = Math.abs(d.x) > 0.5 ? (p.maxX - p.minX) / 2 : (p.maxY - p.minY) / 2;
    const A = { x: c.x - px.x * halfW * 1.08 - d.x * halfD * 0.9, y: c.y - px.y * halfW * 1.08 - d.y * halfD * 0.9 };
    const B = { x: c.x + px.x * halfW * 1.08 + d.x * halfD * 0.9, y: c.y + px.y * halfW * 1.08 + d.y * halfD * 0.9 };
    const m = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
    const v = { x: B.x - A.x, y: B.y - A.y };
    const L = Math.hypot(v.x, v.y) || 1;
    const u = { x: v.x / L, y: v.y / L };
    const nn = { x: -u.y, y: u.x };
    const z = Math.min(90, halfW * 0.25);
    cut = [A, { x: m.x - u.x * z, y: m.y - u.y * z }, { x: m.x - u.x * z * 0.4 + nn.x * z, y: m.y - u.y * z * 0.4 + nn.y * z }, { x: m.x + u.x * z * 0.4 - nn.x * z, y: m.y + u.y * z * 0.4 - nn.y * z }, { x: m.x + u.x * z, y: m.y + u.y * z }, B];
  }
  return { risers, edges, walkPath, start: c0, arrow, label, cut, wall: lay.wall, well: lay.well };
}
