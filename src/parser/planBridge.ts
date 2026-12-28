/**
 * 並んだ 2 つの階が、すき間を渡る 1 本の「窓」でつながって 1 つの塊になる図面。
 * 1 階と 2 階を横に並べ、外壁の通りをそろえて描くと、背景の帯・補助線がすき間を渡り、向かい合う外壁の間の窓に見える。
 * 塊は紙いっぱいに広がって図面枠と見なされ、図が 1 つも残らない。
 * 図が 1 つも見つからないページだけ、窓・開口を 1 か所ずつ外してみて、2 つ以上の図に分かれるものを切る。
 * 切り替え: globalThis.__NO_PLAN_BRIDGE
 */
export function cutPlanBridge<O extends { kind: string; t0: number; t1: number }, G extends { length: number }>(openings: readonly O[], groupsOf: (rest: O[]) => G[]): O[] | null {
  if ((globalThis as { __NO_PLAN_BRIDGE?: boolean }).__NO_PLAN_BRIDGE) return null;
  const cand = openings.filter((o) => (o.kind === 'window' || o.kind === 'open') && o.t1 - o.t0 >= 900).sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0));
  for (const c of cand) {
    const rest = openings.filter((o) => o !== c);
    // 切れ端が離れただけではなく、どちらも建物の図といえる数の壁を持つこと
    if (groupsOf(rest).filter((g) => g.length >= 8).length >= 2) return rest;
  }
  return null;
}
