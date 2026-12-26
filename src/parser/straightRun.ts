/**
 * 直階段を、上下階の 2 枚の図から 1 本の階段として読む。
 *
 * 下の階の図は昇り口から切断線まで、上の階の図は降り口から切断線までしか段を描かないことが多い。
 * どちらの図も「短い直階段」に見えるが、昇り口の端と降り口の端が分かれば、階段の全長が決まる:
 * 住宅の階段は 12〜17 段（踏面 11〜16 枚）なので、昇り口から降り口までは踏面 × 11〜18 になる。
 *  - climbLength: 上下の図の直階段の組の、昇り口から降り口までの長さ（重ね位置の検算にも使う: 長さが足りない重ね方は、階段が昇り切れない）
 *  - joinStraightRuns: 切断線で分かれた 2 つの切れ端を、昇り口から降り口までの同じ範囲にまとめる（切り替え: globalThis.__NO_STRAIGHT_RUN_JOIN）
 *  - bendByUpperMouth: 下の階は直階段・上の階は 2 列あるように見えて、昇り口と降り口が直角 → かね折れ（切り替え: globalThis.__NO_BEND_BY_MOUTH）
 */
import { insideLoops, pointInPolygon } from '../core/geometry';
import type { Floor, Stair, Vec2 } from '../core/types';

type Side = Stair['entry'];
const OPPOSITE: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };
/** 昇る人の右手側の辺（core/stairs.ts の stairFrame と同じ向き） */
const RIGHT_OF: Record<Side, Side> = { n: 'w', s: 'e', w: 's', e: 'n' };
const off = (k: string) => !!(globalThis as Record<string, unknown>)[k];

/** 踏面の枚数の範囲（12〜18 段 = 踏面 11〜17 枚。端の読みの揺れを 1 枚ぶん見る） */
const MIN_TREADS = 10.5;
const MAX_TREADS = 18;

const horiz = (s: Stair) => s.entry === 'w' || s.entry === 'e';
const edge = (s: Stair, sd: Side) => (sd === 'n' ? s.minY : sd === 's' ? s.maxY : sd === 'w' ? s.minX : s.maxX);
const across = (s: Stair): [number, number] => (horiz(s) ? [s.minY, s.maxY] : [s.minX, s.maxX]);

/**
 * 下の階の昇る直階段と、上の階の降りる直階段が同じ 1 本のとき（同じ通り・口が反対の端）の、昇り口から降り口までの踏面の枚数。
 * 比べられない組（向き・通りが違う、段の間隔が読めていない、斜め）は null。d = 上の階を動かす量
 */
export function climbLength(lo: Stair, up: Stair, d: Vec2 = { x: 0, y: 0 }): number | null {
  if (!lo.goesUp || up.goesUp || lo.kind !== 'straight' || up.kind !== 'straight' || lo.tilt || up.tilt) return null;
  if (up.entry !== OPPOSITE[lo.entry]) return null;
  const pitch = lo.treadPitch ?? up.treadPitch;
  if (!pitch || pitch < 180 || pitch > 320) return null;
  if (lo.treadPitch && up.treadPitch && Math.abs(lo.treadPitch - up.treadPitch) > 25) return null;
  const h = horiz(lo);
  const [a0, a1] = across(lo);
  const [b0, b1] = across(up).map((v) => v + (h ? d.y : d.x));
  if (Math.min(a1, b1) - Math.max(a0, b0) < Math.min(a1 - a0, b1 - b0) * 0.7) return null;
  const fwd = lo.entry === 'n' || lo.entry === 'w' ? 1 : -1;
  return ((edge(up, up.entry) + (h ? d.x : d.y) - edge(lo, lo.entry)) * fwd) / pitch;
}

/** 昇り切れる長さか（住宅の段数の範囲） */
export const climbable = (treads: number): boolean => treads >= MIN_TREADS && treads <= MAX_TREADS;

/** 切断線で分かれた直階段の切れ端を、昇り口から降り口までの 1 つの範囲にそろえる。戻り値 = まとめた本数 */
export function joinStraightRuns(floors: Floor[], warnings?: string[]): number {
  if (off('__NO_STRAIGHT_RUN_JOIN')) return 0;
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      for (const up of floors[i + 1].stairs) {
        // 1 列の幅しか無い短い「折り返し」（縦横の比からそう読んだ切れ端）は、上の階の図と合わせて昇り切れる長さになるなら、直階段の昇り始め。
        // 切り替え: globalThis.__NO_RUN_JOIN_STUB
        const stub = !off('__NO_RUN_JOIN_STUB') && lo.kind === 'u' && !lo.flights && !lo.overrun && across(lo)[1] - across(lo)[0] <= 1100;
        const t = climbLength(stub ? { ...lo, kind: 'straight' } : lo, up);
        if (t == null || !climbable(t)) continue;
        const h = horiz(lo);
        const pick = (s: Stair): [number, number] => (h ? [s.minX, s.maxX] : [s.minY, s.maxY]);
        const [r0, r1] = [Math.min(pick(lo)[0], pick(up)[0]), Math.max(pick(lo)[1], pick(up)[1])];
        // 切れ端の間のすき間（2 枚の図の切断線の間）は、踏面 5 枚まで
        const gap = Math.max(pick(lo)[0], pick(up)[0]) - Math.min(pick(lo)[1], pick(up)[1]);
        if (gap > (lo.treadPitch ?? up.treadPitch)! * 5) continue;
        const set = (s: Stair, f: Floor): boolean => {
          const [q0, q1] = pick(s);
          if (q0 - r0 < 150 && r1 - q1 < 150) return false;
          // 足す所が、その階の建物の中で、ほかの部屋（階段・吹抜・ホール以外）に掛からない
          const [c0, c1] = across(s);
          const parts: [number, number][] = [];
          if (q0 - r0 >= 150) parts.push([r0, q0]);
          if (r1 - q1 >= 150) parts.push([q1, r1]);
          for (const [p0, p1] of parts)
            for (const u of [0.1, 0.5, 0.9])
              for (const v of [0.25, 0.75]) {
                const a = p0 + (p1 - p0) * u;
                const c = c0 + (c1 - c0) * v;
                const p = h ? { x: a, y: c } : { x: c, y: a };
                if (f.outline.length && !insideLoops(p, f.outline)) return false;
                // 下の階は、階段の下が収納・トイレになる（切断線の先）。上の階は、降り口から先の段の上に床が残ることがある
                if (s === up && f.rooms.some((r) => !['stairs', 'void', 'hall'].includes(r.type) && r.name !== '室' && pointInPolygon(p, r.polygon))) return false;
              }
          if (h) [s.minX, s.maxX] = [r0, r1];
          else [s.minY, s.maxY] = [r0, r1];
          return true;
        };
        const a = set(lo, floors[i]);
        if (stub && a) {
          lo.kind = 'straight';
          delete lo.turn;
        }
        const b = set(up, floors[i + 1]);
        if (!a && !b) continue;
        n++;
        warnings?.push(`${floors[i].level}階: 階段は、切断線で分かれた${floors[i].level}階と${floors[i + 1].level}階の図の段を合わせて、昇り口から降り口まで 1 本の直階段（踏面 ${Math.round(t)} 枚）として読みました（方眼の「階段」で確かめられます）`);
      }
    }
  }
  return n;
}

/**
 * 下の階の図は昇り始めの列（直階段）、上の階の図は 2 列ある階段室（折り返し・コの字と読んだもの）で、
 * 昇り口の辺と降り口の辺が直角のとき。折り返し・コの字は昇り口と降り口が同じ辺なので、直角なら、かね折れ階段。
 * 根拠: 下の列が、上の階の範囲の「降り口と反対の縁」に沿っている（曲がった先の列が、降り口へ向かう）
 */
export function bendByUpperMouth(floors: Floor[], warnings?: string[]): number {
  if (off('__NO_BEND_BY_MOUTH')) return 0;
  let n = 0;
  for (let i = 0; i + 1 < floors.length; i++) {
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp || lo.kind !== 'straight' || lo.tilt) continue;
      const [c0, c1] = across(lo);
      const lane = c1 - c0;
      if (lane < 650 || lane > 1150) continue;
      for (const up of floors[i + 1].stairs) {
        if (up.goesUp || (up.kind !== 'u' && up.kind !== 'uOpen') || up.tilt || horiz(up) === horiz(lo)) continue;
        // 下の列は、降り口と反対の縁に沿う
        const far = OPPOSITE[up.entry];
        if (Math.abs(edge(lo, far) - edge(up, far)) > 200) continue;
        // 下の列の先は、上の階の範囲の角まで届く。昇り口は、上の階の範囲の反対の縁の近く
        const ahead = OPPOSITE[lo.entry];
        const tip = Math.abs(edge(lo, ahead) - edge(up, ahead));
        const foot = (edge(up, lo.entry) - edge(lo, lo.entry)) * (lo.entry === 'n' || lo.entry === 'w' ? -1 : 1);
        if (tip > 1000 || foot < -500 || foot > 700) continue;
        const depth = Math.abs(edge(up, up.entry) - edge(up, far));
        if (depth < lane + 400 || depth > 4600) continue;
        const rect = { minX: up.minX, minY: up.minY, maxX: up.maxX, maxY: up.maxY };
        // 昇り口の端は、下の階の図の最初の段
        const k = lo.entry === 'n' ? 'minY' : lo.entry === 's' ? 'maxY' : lo.entry === 'w' ? 'minX' : 'maxX';
        rect[k] = lo[k];
        const turn: 'left' | 'right' = RIGHT_OF[lo.entry] === up.entry ? 'right' : 'left';
        const fw = Math.round(lane);
        Object.assign(lo, rect, { kind: 'l', turn, flightWidth: fw });
        Object.assign(up, rect, { kind: 'l', turn: turn === 'right' ? 'left' : 'right', flightWidth: fw });
        delete up.midRun;
        delete up.cornerSteps;
        n++;
        warnings?.push(`${floors[i].level}階: 階段は、昇り口（${floors[i].level}階）と降り口（${floors[i + 1].level}階）が直角なので、かね折れ階段として読みました（方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  }
  return n;
}
