/**
 * 角の升のある階段の読み取り。
 *  - endCorner: まっすぐな列の片方の端だけが、角の升（踊り場か回り段）で横へ曲がる階段。段の線の並びだけを範囲にすると、升が落ちて、
 *    まっすぐな階段が壁に向かって昇り始める（切り替え: globalThis.__NO_END_CORNER）
 *  - straightenNarrow: 1 列ぶんの幅しか無い「折り返し」は直階段（縦横の比・歩行線の描き方だけでそう読めたもの。切り替え: __NO_NARROW_STRAIGHT）
 *  - joinUpperCorner: 下の階の図は最初の脚だけ（先の脚は切断線の先）、上の階の図でかね折れと読めた階段を、同じ形にそろえる（__NO_UPPER_CORNER）
 *  - joinLowerCorner: その逆。下の階がかね折れ、上の階が長い列だけの直階段（__NO_LOWER_CORNER）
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
  /** 升の先に続く短い脚（段 1〜4 枚）の長さ。無ければ升からそのまま出入りする（切り替え: globalThis.__NO_CORNER_LEG） */
  leg?: number;
  /** 歩行線が横の縁を越えて外へ出て、その先に UP・DN の文字がある（縁に壁・下がり壁の線があっても、そこが口） */
  through?: boolean;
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
    /**
     * 手すり・側板の内側だけに段の線を引いた脚: 段の線は升の幅より短く（列の段の線とほぼ同じ長さ）、升の縁も手すりのぶん（60〜180）先にある。
     * 縁の線の先に、同じ間隔（180〜300、差 25 以内）の線が 2〜3 本続くときだけ。切り替え: globalThis.__NO_RAILED_LEG
     */
    const railedLeg = (hi: boolean, lines: typeof along, x0: number, x1: number): number => {
      const cs = lines
        .filter((l) => l.lo >= x0 - 30 && l.hi <= x1 + 30 && l.hi - l.lo >= Math.max(500, lane * 0.8))
        .map((l) => (hi ? l.c - c1 : c0 - l.c))
        .sort((p, v) => p - v);
      const edge = cs.find((d) => d >= 60 && d <= 180);
      if (edge == null) return 0;
      const steps: number[] = [];
      let end = edge;
      for (const d of cs) if (d - end >= 180 && d - end <= 300 && (!steps.length || Math.abs(d - end - steps[0]) <= 25)) { steps.push(d - end); end = d; }
      return steps.length >= 2 && steps.length <= 3 ? end : 0;
    };
    /** 升の横の縁の先に続く短い脚の長さ: 升の幅いっぱいの線（段の線）が、縁から 180〜300 の間隔で 1〜4 本並ぶ所まで */
    const leg = (hi: boolean, lines: typeof along, x0: number, x1: number): number => {
      const cs = lines.filter((l) => Math.min(l.hi, x1) - Math.max(l.lo, x0) >= (x1 - x0) * 0.7 && l.hi - l.lo <= (x1 - x0) * 1.4).map((l) => (hi ? l.c - c1 : c0 - l.c)).sort((p, v) => p - v);
      let end = 0;
      let n = 0;
      for (const d of cs) if (d - end >= 180 && d - end <= 300) { end = d; n++; }
      if (!n && !off('__NO_RAILED_LEG')) return railedLeg(hi, lines, x0, x1);
      return n <= 4 ? end : 0;
    };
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
      if ((m && m !== out) || twin(hi)) return null;
      const legLen = off('__NO_CORNER_LEG') ? 0 : leg(hi, along, s0, s1);
      return { ...made(out, 1 + angles[hi ? 1 : 0].length, 'winder'), ...(legLen ? { leg: legLen } : {}) };
    }
    if (angles[0].length) return null; // ×印（収納・吹抜）
    // 歩行線: 列の真ん中の線が升まで来て、そこから横の縁へ折れる。
    // 線は升の縁で切れて、列の側・横の脚の側で少し（80 まで）ずれて描き直されていることがある
    const chain = !off('__NO_CORNER_LEG');
    /** 位置 v の辺りで折れて、列の側へ続く「列に沿う線」（升の中だけの線は、升の縁から続きがあること） */
    const toLane = (c: number, v: number): boolean =>
      along.some((l) => {
        if (Math.abs(l.c - c) > 40 || Math.abs((lo ? l.lo : l.hi) - v) > 60) return false;
        const far = lo ? l.hi - a0 : a1 - l.lo;
        if (far > 150) return true;
        return chain && far >= -60 && along.some((k) => k !== l && Math.abs(k.c - c) <= 80 && (lo ? Math.abs(k.lo - l.hi) <= 60 && k.hi > a0 + 150 : Math.abs(k.hi - l.lo) <= 60 && k.lo < a1 - 150));
      });
    for (const x of across) {
      if (x.a < s0 + gap * 0.25 || x.a > s1 - gap * 0.25) continue;
      for (const [from, to, hi] of [[x.lo, x.hi, true], [x.hi, x.lo, false]] as const) {
        if (Math.abs(from - (c0 + c1) / 2) > lane * 0.2) continue;
        // 横の縁まで
        let past = hi ? to - c1 : c0 - to;
        if (past < -120) continue;
        if (!toLane(from, x.a)) continue;
        // 横の縁の先へ続く線の端。その端から列の側へ折れて戻るなら、折り返しの踊り場を渡る歩行線
        let tip = to;
        if (chain) for (const k of across) if (k !== x && Math.abs(k.a - x.a) <= 80 && (hi ? k.lo - tip <= 60 && k.hi > tip : tip - k.hi <= 60 && k.lo < tip)) tip = hi ? k.hi : k.lo;
        past = hi ? tip - c1 : c0 - tip;
        const back = along.some((l) => Math.abs(l.c - tip) <= 60 && (lo ? Math.abs(l.lo - x.a) <= 90 && l.hi > a0 - 60 : Math.abs(l.hi - x.a) <= 90 && l.lo < a1 + 60));
        if (back || past > (chain ? 1100 : 330)) continue;
        const legLen = chain ? leg(hi, along, s0, s1) : 0;
        // 縁よりはっきり先（330 超）まで線が続くのに、そこに段の線が無ければ、階段の歩行線とは決めない
        if (past > 330 && !legLen) continue;
        const out = lateral(hi);
        // 切り替え: globalThis.__NO_CORNER_THROUGH
        const through = !off('__NO_CORNER_THROUGH') && m === out && past >= 0 && q.marks.some((t) => Math.abs(A(t) - x.a) <= 200 && (hi ? C(t) - tip : tip - C(t)) > 0 && (hi ? C(t) - tip : tip - C(t)) < 400);
        if (!m || m === out) return { ...made(out, 1, 'walk'), ...(legLen ? { leg: legLen } : {}), ...(through ? { through } : {}) };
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
    if (!e || !q.wallAt || e.leg || e.through) return e;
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

const legs = new WeakMap<Stair, { end: Side; out: Side; leg: number }>();
/** 升の先の短い脚まで読んだ階段を覚えておく（yieldLeg で使う） */
export const noteLeg = (s: Stair, c: EndCorner | null): void => {
  if (c?.leg) legs.set(s, { end: c.end, out: c.out, leg: c.leg });
};

/** 短い脚を外した直階段の範囲と口（脚まで読んだ階段でなければ null） */
export function withoutLeg(s: Stair): Stair | null {
  const g = legs.get(s);
  if (!g || s.kind !== 'l') return null;
  const o: Stair = { ...s, kind: 'straight', entry: s.entry === g.out ? g.end : s.entry };
  if (g.out === 'n') o.minY += g.leg;
  else if (g.out === 's') o.maxY -= g.leg;
  else if (g.out === 'w') o.minX += g.leg;
  else o.maxX -= g.leg;
  delete o.turn;
  delete o.cornerSteps;
  delete o.flightWidth;
  return o;
}
/** 短い脚を外して、直階段に戻す */
export function dropLeg(s: Stair): void {
  const o = withoutLeg(s);
  if (!o) return;
  legs.delete(s);
  delete s.turn;
  delete s.cornerSteps;
  delete s.flightWidth;
  Object.assign(s, o);
}

/**
 * 升の先の短い脚は、切断線で途中まで（段 1〜2 枚）しか描かれていないことがある。隣の階の図で同じ階段の 2 つの脚が段の列として読めていれば、
 * 形と範囲はそちらに任せる: 脚を外した直階段に戻し、上下階を合わせる決まり（joinShortLegStairs など）に渡す
 */
export function yieldLeg(floors: Floor[], flightsOf: (s: Stair) => number | undefined): void {
  floors.forEach((f, i) => {
    for (const s of f.stairs) {
      if (!legs.has(s) || s.kind !== 'l') continue;
      const mate = floors[s.goesUp ? i + 1 : i - 1]?.stairs.find((o) => {
        if (o.goesUp === s.goesUp || o.kind === 'straight' || (flightsOf(o) ?? 0) < 2) return false;
        const w = Math.min(s.maxX, o.maxX) - Math.max(s.minX, o.minX);
        const d = Math.min(s.maxY, o.maxY) - Math.max(s.minY, o.minY);
        return w > 0 && d > 0 && w * d >= 0.4 * Math.min((s.maxX - s.minX) * (s.maxY - s.minY), (o.maxX - o.minX) * (o.maxY - o.minY));
      });
      if (!mate) continue;
      dropLeg(s);
      trace(`${f.level}F 升の先の短い脚は、隣の階の 2 列の読みに任せる`);
    }
  });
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

/**
 * 列の最後の段の線を、階段室いっぱいの「開口だけの壁」と読んだもの（長さの 9 割以上が戸の無い口）を消す。
 * 角まで階段にすると、段の途中に下がり壁が横切ってしまう
 */
function dropStepWall(f: Floor, s: Stair, tall: boolean): void {
  const gone = new Set<string>();
  for (const w of f.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    const [c0, c1, a0, a1] = tall ? [w.a.y, w.b.y, w.a.x, w.b.x] : [w.a.x, w.b.x, w.a.y, w.b.y];
    const [r0, r1, q0, q1] = tall ? [s.minY, s.maxY, s.minX, s.maxX] : [s.minX, s.maxX, s.minY, s.maxY];
    if (w.exterior || Math.abs(c0 - c1) > 30 || Math.min(c0, c1) < r0 + 300 || Math.max(c0, c1) > r1 - 300) continue;
    if (Math.min(a0, a1) < q0 - 100 || Math.max(a0, a1) > q1 + 100) continue;
    const mine = f.openings.filter((o) => o.wallId === w.id);
    if (mine.every((o) => o.kind === 'open') && mine.reduce((n, o) => n + o.t1 - o.t0, 0) >= L * 0.9) gone.add(w.id);
  }
  if (!gone.size) return;
  f.walls = f.walls.filter((w) => !gone.has(w.id));
  f.openings = f.openings.filter((o) => !gone.has(o.wallId));
}

/**
 * joinUpperCorner の逆: 下の階の図はかね折れ（短い脚 → 角 → 長い列の手前）、上の階の図は長い列だけの直階段と読めたとき、両方を同じかね折れにする。
 * 下の階の図は切断線まで、上の階の図は角の手前までしか列にならないので、どちらも階段の一部しか囲めていなかった。
 * 上の階の列が、下の階の「曲がった先の列」と同じ通りにあり、降り口が昇りきる側の辺で、角の手前まで続いているときだけ。
 * 切り替え: globalThis.__NO_LOWER_CORNER
 */
export function joinLowerCorner(floors: Floor[], warnings?: string[]): number {
  if (off('__NO_LOWER_CORNER')) return 0;
  const edge = (s: Rect, sd: Side) => (sd === 'n' ? s.minY : sd === 's' ? s.maxY : sd === 'w' ? s.minX : s.maxX);
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++)
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp || lo.kind !== 'l' || !lo.turn || lo.tilt) continue;
      const top = lo.turn === 'right' ? RIGHT_OF[lo.entry] : OPPOSITE[RIGHT_OF[lo.entry]];
      const far = OPPOSITE[top];
      const fw = lo.flightWidth ?? 910;
      // 曲がった先の列の幅の範囲（昇り口の反対側に寄っている）
      const back = edge(lo, OPPOSITE[lo.entry]);
      const dir = lo.entry === 'w' || lo.entry === 'n' ? -1 : 1;
      const lane = [back, back + dir * fw].sort((p, q) => p - q);
      const tall = top === 'n' || top === 's';
      for (const up of floors[i + 1].stairs) {
        if (up.goesUp || up.kind !== 'straight' || up.tilt || up.entry !== top) continue;
        const [q0, q1] = tall ? [up.minX, up.maxX] : [up.minY, up.maxY];
        const [w0, w1] = tall ? [lo.minX, lo.maxX] : [lo.minY, lo.maxY];
        if (q0 < w0 - 200 || q1 > w1 + 200 || Math.min(q1, lane[1]) - Math.max(q0, lane[0]) < fw * 0.8) continue;
        // 上の階の列は、角の手前（下の階の遠い端から 1 列ぶん）で終わり、昇りきる側は下の階の読みより先
        const s = top === 'n' || top === 'w' ? 1 : -1;
        const short = (edge(lo, far) - edge(up, far)) * s;
        const beyond = (edge(lo, top) - edge(up, top)) * s;
        if (short < fw * 0.5 || short > fw + 500 || beyond < 300) continue;
        const rect: Rect = { minX: lo.minX, minY: lo.minY, maxX: lo.maxX, maxY: lo.maxY };
        rect[top === 'n' ? 'minY' : top === 's' ? 'maxY' : top === 'w' ? 'minX' : 'maxX'] = edge(up, top);
        if ((tall ? rect.maxY - rect.minY : rect.maxX - rect.minX) > 4600) continue;
        const same = { ...rect, flightWidth: Math.round(fw), ...(lo.cornerSteps ? { cornerSteps: lo.cornerSteps } : {}) };
        Object.assign(lo, same);
        Object.assign(up, same, { kind: 'l', turn: lo.turn === 'right' ? 'left' : 'right' });
        dropStepWall(floors[i + 1], up, tall);
        n++;
        trace(`${floors[i + 1].level}F 下の階の図のかね折れに合わせた: ${Math.round(rect.minX)},${Math.round(rect.minY)}-${Math.round(rect.maxX)},${Math.round(rect.maxY)} 降り口=${up.entry}`);
        warnings?.push(`${floors[i + 1].level}階: 階段は、${floors[i].level}階の図の形に合わせて、角で曲がるかね折れ階段として読みました（方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  return n;
}
