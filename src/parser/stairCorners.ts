/**
 * 角の升のある階段の読み取り。
 *  - endCorner: まっすぐな列の片方の端だけが、角の升（踊り場か回り段）で横へ曲がる階段。段の線の並びだけを範囲にすると、升が落ちて、
 *    まっすぐな階段が壁に向かって昇り始める（切り替え: globalThis.__NO_END_CORNER）
 *  - straightenNarrow: 1 列ぶんの幅しか無い「折り返し」は直階段（縦横の比・歩行線の描き方だけでそう読めたもの。切り替え: __NO_NARROW_STRAIGHT）
 *  - joinUpperCorner: 下の階の図は最初の脚だけ（先の脚は切断線の先）、上の階の図でかね折れと読めた階段を、同じ形にそろえる（__NO_UPPER_CORNER）
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import type { Seg } from './walls';

type Side = Stair['entry'];
type Rect = { minX: number; minY: number; maxX: number; maxY: number };
const OPPOSITE: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };
/** 昇る人の右手側の辺（core/stairs.ts の stairFrame と同じ向き） */
const RIGHT_OF: Record<Side, Side> = { n: 'w', s: 'e', w: 's', e: 'n' };
const off = (k: string) => !!(globalThis as Record<string, unknown>)[k];
const trace = (t: string) => (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(t);

export interface EndCorner {
  /** 升のある端（列の並ぶ向きの辺）と、升の奥行（列の端から壁まで） */
  end: Side;
  depth: number;
  /** 升から出入りする辺 */
  out: Side;
  /** 角の段数（斜めの線の数から。線が無ければ踊り場） */
  steps: 1 | 2 | 3;
  /** 何から分かったか */
  by: 'winder' | 'walk' | 'number';
}

/**
 * 列 r（alongX = 横に並ぶ段）の片方の端に、角の升が付いているか。gap = 列の端から壁までの距離（壁に当たらなければ null）。
 * 升は段の幅とほぼ同じ奥行（550〜1,250）で、次のどれかがあること:
 *  - 回り段の線: 曲がる内側の角から出る斜めの線（出入りする辺 = その角のある側）
 *  - 歩行線: 列の真ん中を通る線が升の中で直角に折れて、横の縁へ出る
 *  - 段の番号: 升の中の番号が列の番号に続き、UP・DN の文字が升の横にある
 * 升の横の口が壁でふさがっているとき（折り返しの手前の半分・行き止まりの収納）と、
 * 両端とも当てはまる形（コの字の 3 方回り）と、出る側が決まらない形は null
 */
export function endCorner(q: { r: Rect; alongX: boolean; gapLo: number | null; gapHi: number | null; segs: Seg[]; marks: Vec2[]; numbers: (Vec2 & { n: number })[]; wallAt?: (p: Vec2) => boolean }): EndCorner | null {
  if (off('__NO_END_CORNER')) return null;
  const { r, alongX } = q;
  const A = (p: Vec2) => (alongX ? p.x : p.y);
  const C = (p: Vec2) => (alongX ? p.y : p.x);
  const [a0, a1, c0, c1] = alongX ? [r.minX, r.maxX, r.minY, r.maxY] : [r.minY, r.maxY, r.minX, r.maxX];
  const lane = c1 - c0;
  if (lane < 650 || lane > 1200) return null;
  const lateral = (hi: boolean): Side => (alongX ? (hi ? 's' : 'n') : hi ? 'e' : 'w');
  const at = (lo: boolean, gap: number | null): EndCorner | null => {
    if (gap == null || gap < 550 || gap > 1250 || Math.abs(gap - lane) > 350) return null;
    const s0 = lo ? a0 - gap : a1;
    const s1 = lo ? a0 : a1 + gap;
    const inner = lo ? a0 : a1;
    const inside = (p: Vec2, m = 100) => A(p) > s0 - m && A(p) < s1 + m && C(p) > c0 - m && C(p) < c1 + m;
    // 回り段の線: 端の 1 つが、列の側の角（曲がる内側の角）にある
    const angles: [number[], number[]] = [[], []];
    const across: { a: number; lo: number; hi: number }[] = [];
    const along: { c: number; lo: number; hi: number }[] = [];
    for (const sg of q.segs) {
      if (sg.dashed) continue;
      const da = Math.abs(A(sg.a) - A(sg.b));
      const dc = Math.abs(C(sg.a) - C(sg.b));
      const L = Math.hypot(da, dc);
      if (L < 250) continue;
      if (da < 6) across.push({ a: A(sg.a), lo: Math.min(C(sg.a), C(sg.b)), hi: Math.max(C(sg.a), C(sg.b)) });
      else if (dc < 6) along.push({ c: C(sg.a), lo: Math.min(A(sg.a), A(sg.b)), hi: Math.max(A(sg.a), A(sg.b)) });
      const deg = (Math.atan2(dc, da) * 180) / Math.PI;
      if (L < 500 || deg < 22 || deg > 68 || !inside(sg.a) || !inside(sg.b)) continue;
      for (const [k, c] of [[0, c0], [1, c1]] as const) {
        const near = (p: Vec2) => Math.hypot(A(p) - inner, C(p) - c) <= 170;
        if (near(sg.a) !== near(sg.b) && !angles[k].some((v) => Math.abs(v - deg) <= 10)) angles[k].push(deg);
      }
    }
    const markSide = (): Side | null => {
      const ks = q.marks.filter((t) => A(t) > s0 - 150 && A(t) < s1 + 100 && (C(t) < c0 + 50 || C(t) > c1 - 50) && C(t) > c0 - 900 && C(t) < c1 + 900).map((t) => C(t) > (c0 + c1) / 2);
      return ks.length && ks.every((k) => k === ks[0]) ? lateral(ks[0]) : null;
    };
    const end: Side = alongX ? (lo ? 'w' : 'e') : lo ? 'n' : 's';
    const made = (out: Side, steps: number, by: EndCorner['by']): EndCorner => ({ end, depth: gap, out, steps: Math.max(1, Math.min(3, steps)) as 1 | 2 | 3, by });
    const m = markSide();
    // 隣の升にも斜めの線があれば、折り返しの回り段（2 つの升で半回転）。端だけ曲がる階段ではない
    const twin = (hi: boolean) =>
      q.segs.some((sg) => {
        const deg = (Math.atan2(Math.abs(C(sg.a) - C(sg.b)), Math.abs(A(sg.a) - A(sg.b))) * 180) / Math.PI;
        const [n0, n1] = hi ? [c1, c1 + lane + 150] : [c0 - lane - 150, c0];
        return !sg.dashed && deg >= 22 && deg <= 68 && Math.hypot(A(sg.a) - A(sg.b), C(sg.a) - C(sg.b)) >= 500 && [sg.a, sg.b].every((p) => A(p) > s0 - 100 && A(p) < s1 + 100 && C(p) > n0 - 60 && C(p) < n1 + 60);
      });
    if (angles[0].length !== angles[1].length && !(angles[0].length && angles[1].length)) {
      const hi = angles[1].length > 0;
      const out = lateral(hi);
      return (m && m !== out) || twin(hi) ? null : made(out, 1 + angles[hi ? 1 : 0].length, 'winder');
    }
    if (angles[0].length) return null; // ×印（収納・吹抜）
    // 歩行線: 列の真ん中の線が升まで来て、そこから横の縁へ折れる
    for (const x of across) {
      if (x.a < s0 + gap * 0.25 || x.a > s1 - gap * 0.25) continue;
      for (const [from, to, hi] of [[x.lo, x.hi, true], [x.hi, x.lo, false]] as const) {
        if (Math.abs(from - (c0 + c1) / 2) > lane * 0.2) continue;
        // 横の縁まで（隣の列の真ん中まで続く線は、折り返しの踊り場を渡る歩行線）
        const past = hi ? to - c1 : c0 - to;
        if (past < -120 || past > 330) continue;
        const joined = along.some((l) => Math.abs(l.c - from) <= 40 && (lo ? Math.abs(l.lo - x.a) <= 60 && l.hi > a0 + 150 : Math.abs(l.hi - x.a) <= 60 && l.lo < a1 - 150));
        const out = lateral(hi);
        if (joined && (!m || m === out)) return made(out, 1, 'walk');
      }
    }
    // 段の番号: 升の中の番号と、列のいちばん近い段の番号が続いている
    if (m) {
      const run = q.numbers.filter((t) => A(t) > a0 - 20 && A(t) < a1 + 20 && C(t) > c0 - 100 && C(t) < c1 + 100).sort((x, y) => Math.abs(A(x) - inner) - Math.abs(A(y) - inner));
      const sq = q.numbers.filter((t) => inside(t, 0) && !run.includes(t));
      if (sq.length && run.length >= 2 && Math.abs(run[0].n - run[1].n) === 1) {
        const step = run[0].n - run[1].n;
        if (sq.some((t) => t.n === run[0].n + step)) return made(m, sq.filter((t) => (t.n - run[0].n) * step > 0 && (t.n - run[0].n) * step <= 3).length, 'number');
      }
    }
    return null;
  };
  /** 横の口が開いているか: 升の横の縁の 1/4・1/2・3/4 から外へ 250 までに、3 本のうち 2 本以上で壁に当たれば、ふさがっている */
  const open = (e: EndCorner | null): EndCorner | null => {
    if (!e || !q.wallAt) return e;
    const lowEnd = e.end === 'w' || e.end === 'n';
    const lowSide = e.out === 'n' || e.out === 'w';
    const hits = [0.25, 0.5, 0.75].filter((k) => {
      const a = lowEnd ? a0 - e.depth * k : a1 + e.depth * k;
      for (let d = 0; d <= 250; d += 25) {
        const c = lowSide ? c0 - d : c1 + d;
        if (q.wallAt!(alongX ? { x: a, y: c } : { x: c, y: a })) return true;
      }
      return false;
    });
    return hits.length >= 2 ? null : e;
  };
  const lo = open(at(true, q.gapLo));
  const hi = open(at(false, q.gapHi));
  return lo && hi ? null : (lo ?? hi);
}

/**
 * 端の升から、昇り口（降りる階段は降り口）の辺と曲がる向きを決める。mouth = 図面の文字などから読んだ口の辺。
 * 口が升のある端（またはその横）なら、升の横が口。口が反対の端なら、列をまっすぐ進んだ先の升で曲がる
 */
export function cornerMouth(c: EndCorner, mouth: Side): { entry: Side; turn: 'left' | 'right' } {
  if (mouth === OPPOSITE[c.end]) return { entry: mouth, turn: RIGHT_OF[mouth] === c.out ? 'right' : 'left' };
  return { entry: c.out, turn: RIGHT_OF[c.out] === OPPOSITE[c.end] ? 'right' : 'left' };
}

const narrowed = new WeakSet<Stair>();
/** もともと「折り返し」と読めていて、幅から直階段に直したもの */
export const wasNarrowed = (s: Stair): boolean => narrowed.has(s);

/** 1 列ぶんの幅（1,300 以下）しか無く、昇る向きに 1,800 以上ある「折り返し」は、直階段にする（2 列を並べられない） */
export function straightenNarrow(floors: Floor[]): void {
  if (off('__NO_NARROW_STRAIGHT')) return;
  for (const f of floors)
    for (const s of f.stairs) {
      if (s.kind !== 'u' || s.flights || s.tilt || s.overrun) continue;
      const h = s.entry === 'w' || s.entry === 'e';
      const [run, lane] = h ? [s.maxX - s.minX, s.maxY - s.minY] : [s.maxY - s.minY, s.maxX - s.minX];
      // 1 列の幅は 1,100 まで（1.5 列ぶんの幅は、曲がった先の短い脚まで読めているかね折れのことがある）
      if (lane > 1100 || lane < 600 || run < 1800) continue;
      s.kind = 'straight';
      delete s.turn;
      narrowed.add(s);
      trace(`${f.level}F 1 列の幅の折り返し → 直階段 ${Math.round(s.minX)},${Math.round(s.minY)}-${Math.round(s.maxX)},${Math.round(s.maxY)}`);
    }
}

/**
 * 下の階は最初の脚だけの直階段、上の階の図では同じ階段がかね折れ（降り口 → 角 → 昇り口の側の脚）と読めているとき、下の階も同じかね折れにする。
 * 下の階の脚が、上の階の「降りていった先の脚」と同じ通りにあり、昇り口の辺が、その脚の先の辺と同じときだけ
 */
export function joinUpperCorner(floors: Floor[], warnings?: string[]): number {
  if (off('__NO_UPPER_CORNER')) return 0;
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++)
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp || lo.kind !== 'straight' || lo.tilt) continue;
      const h = lo.entry === 'w' || lo.entry === 'e';
      const lane: [number, number] = h ? [lo.minY, lo.maxY] : [lo.minX, lo.maxX];
      if (lane[1] - lane[0] < 650 || lane[1] - lane[0] > 1300) continue;
      for (const up of floors[i + 1].stairs) {
        if (up.goesUp || up.kind !== 'l' || !up.turn || up.tilt) continue;
        const foot = up.turn === 'right' ? RIGHT_OF[up.entry] : OPPOSITE[RIGHT_OF[up.entry]];
        if (foot !== lo.entry) continue;
        // 降りていった先の脚は、降り口の反対の辺に沿う
        const far = OPPOSITE[up.entry];
        const edge = (s: Rect, sd: Side) => (sd === 'n' ? s.minY : sd === 's' ? s.maxY : sd === 'w' ? s.minX : s.maxX);
        if (Math.abs(edge(lo, far) - edge(up, far)) > 250) continue;
        const [r0, r1, u0, u1] = h ? [lo.minX, lo.maxX, up.minX, up.maxX] : [lo.minY, lo.maxY, up.minY, up.maxY];
        if (r0 < u0 - 700 || r1 > u1 + 700 || Math.min(r1, u1) - Math.max(r0, u0) < (r1 - r0) * 0.6) continue;
        if (Math.abs(edge(lo, lo.entry) - edge(up, foot)) > 700) continue;
        // 昇り口の端は、下の階の図の最初の段
        const rect: Rect = { minX: up.minX, minY: up.minY, maxX: up.maxX, maxY: up.maxY };
        rect[foot === 'n' ? 'minY' : foot === 's' ? 'maxY' : foot === 'w' ? 'minX' : 'maxX'] = edge(lo, foot);
        const fw = Math.round(up.flightWidth ?? lane[1] - lane[0]);
        Object.assign(lo, rect, { kind: 'l', turn: up.turn === 'right' ? 'left' : 'right', flightWidth: fw, ...(up.cornerSteps ? { cornerSteps: up.cornerSteps } : {}) });
        Object.assign(up, rect, { flightWidth: fw });
        n++;
        trace(`${floors[i].level}F 上の階の図のかね折れに合わせた: ${Math.round(rect.minX)},${Math.round(rect.minY)}-${Math.round(rect.maxX)},${Math.round(rect.maxY)} 昇り口=${lo.entry} 回り=${lo.turn}`);
        warnings?.push(`${floors[i].level}階: 階段は、${floors[i + 1].level}階の図の形に合わせて、角で曲がるかね折れ階段として読みました（${floors[i].level}階の図は最初の列だけ。方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  return n;
}
