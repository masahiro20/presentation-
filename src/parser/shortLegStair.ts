/**
 * 最初の列が短いかね折れ階段（2〜3 段昇って、角で曲がって長い列を昇る）。
 *
 * 下の階の図は、長い列の手前だけ（切断線まで）が段として読め、短い最初の列は落ちる。上の階の図は、角の升まで描かれるので
 * 1.5 列ぶんの幅の四角になり、「折り返し」と読まれる。どちらの図でも昇り口が違う所になっていた。
 *
 * 根拠: 下の階の UP の文字が、上の階の階段の「降り口から遠い端の角の升」の先（長い列と反対の縁）にある。
 * 角の升を手すりだけで描いた図（壁が無い）では、上の階の範囲が升の手前で切れて、幅だけ広い「直階段」になる。
 * UP の文字が、その範囲の先の 1 升ぶんの横にあれば、升まで伸ばす。
 * 元に戻す切り替え: globalThis.__NO_SHORT_LEG_STAIR（升まで伸ばす分だけなら __NO_SHORT_LEG_BEYOND）
 */
import type { Floor, Stair, Vec2 } from '../core/types';

type Side = Stair['entry'];
/** 昇る人の右手側の辺（core/stairs.ts の stairFrame と同じ向き） */
const RIGHT_OF: Record<Side, Side> = { n: 'w', s: 'e', w: 's', e: 'n' };

export function joinShortLegStairs(floors: Floor[], marksOf: (f: Floor) => { up: Vec2[] } | undefined, warnings?: string[]): void {
  if ((globalThis as { __NO_SHORT_LEG_STAIR?: boolean }).__NO_SHORT_LEG_STAIR) return;
  for (let i = 0; i + 1 < floors.length; i++) {
    const ups = marksOf(floors[i])?.up ?? [];
    if (!ups.length) continue;
    for (const U of floors[i + 1].stairs) {
      const beyond = U.kind === 'straight' && !(globalThis as { __NO_SHORT_LEG_BEYOND?: boolean }).__NO_SHORT_LEG_BEYOND;
      if (U.goesUp || U.tilt || !(U.kind === 'u' || beyond) || U.turn) continue;
      const hz = U.entry === 'w' || U.entry === 'e';
      const [a0, a1, c0, c1] = hz ? [U.minX, U.maxX, U.minY, U.maxY] : [U.minY, U.maxY, U.minX, U.maxX];
      // 1.3〜2 列ぶんの幅（2 列そろっていれば本当の折り返し）で、奥行は幅の 1.6 倍以上
      if (c1 - c0 < 1150 || c1 - c0 > 1700 || a1 - a0 < (c1 - c0) * 1.6 || a1 - a0 > 4600) continue;
      const entryLow = U.entry === 'w' || U.entry === 'n';
      for (const A of floors[i].stairs) {
        if (!A.goesUp || A.kind === 'l' || A.kind === 'uOpen') continue;
        const [p0, p1, q0, q1] = hz ? [A.minX, A.maxX, A.minY, A.maxY] : [A.minY, A.maxY, A.minX, A.maxX];
        const lane = q1 - q0;
        if (lane < 700 || lane > 1150 || c1 - c0 - lane < 250) continue;
        if (Math.min(a1, p1) - Math.max(a0, p0) < (p1 - p0) * 0.8) continue;
        // 長い列は、上の階の範囲のどちらかの縁に寄っている。短い列はその反対の縁へ出る
        const low = Math.abs(q0 - c0) <= 150;
        const high = Math.abs(q1 - c1) <= 150;
        if (low === high) continue;
        const legEdge = low ? c1 : c0;
        const out = low ? 1 : -1;
        const cornerLo = beyond ? (entryLow ? a1 : a0 - lane) : entryLow ? a1 - lane : a0;
        const hit = ups.some((t) => {
          const along = hz ? t.x : t.y;
          const cross = ((hz ? t.y : t.x) - legEdge) * out;
          return along > cornerLo && along < cornerLo + lane && cross > -400 && cross < 500;
        });
        if (!hit) continue;
        const entry: Side = hz ? (low ? 's' : 'n') : low ? 'e' : 'w';
        const rect = { minX: U.minX, minY: U.minY, maxX: U.maxX, maxY: U.maxY };
        if (beyond) {
          const [k, v] = entryLow ? [hz ? 'maxX' : 'maxY', a1 + lane] as const : [hz ? 'minX' : 'minY', a0 - lane] as const;
          rect[k] = v;
          U[k] = v;
        }
        const turn = RIGHT_OF[entry] === U.entry ? 'right' : 'left';
        Object.assign(A, rect, { kind: 'l', entry, turn, flightWidth: Math.round(lane) });
        Object.assign(U, { kind: 'l', turn: turn === 'right' ? 'left' : 'right', flightWidth: Math.round(lane) });
        warnings?.push(`${floors[i].level}階: 階段は、昇り口の UP の文字と${floors[i + 1].level}階の図から、最初の列が短いかね折れ階段として読みました（方眼の「階段」で形を確かめられます）`);
        break;
      }
    }
  }
}
