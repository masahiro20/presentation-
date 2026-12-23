/**
 * 物入の前の面: 線（建具・壁）が描かれていなくても、向かい合う 2 つの柱の四角が、物入の前の面の位置を示していることがある。
 *
 * 折れ戸の線を消した図面で、奥行 455mm の「物入」が、部屋の戸の並ぶ前の廊下とひと続きの「物入 3.6 帖」になっていた
 * （廊下が収納の床になり、部屋の戸が物入に向いて開く）。
 * 決まり: 物入の名前のある区画で、向かい合う壁の中の柱どうしを結ぶ線が区画を 2 つに分け、名前のある側が奥行 350〜1,000mm の細長い所、
 * もう片方が 2 ㎡以上で、ほかの部屋の戸（doors）がもう片方に面しているときだけ、もう片方の升を返す。壁は足さない
 */
import type { Vec2 } from '../core/types';
import type { Grid } from './raster';

export function restBeyondClosetFront(grid: Grid, labels: Int32Array, l: number, name: Vec2, posts: Vec2[], doors: Vec2[]): number[] | null {
  if ((globalThis as { __NO_CLOSET_FRONT?: boolean }).__NO_CLOSET_FRONT || !doors.length) return null;
  const { w, h, res } = grid;
  const cells: { i: number; x: number; y: number }[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (labels[i] === l) cells.push({ i, ...grid.centerOf(x, y) });
    }
  if (!cells.length) return null;
  const lab = (p: Vec2) => {
    const [x, y] = grid.cellOf(p);
    return x >= 0 && y >= 0 && x < w && y < h ? labels[y * w + x] : 0;
  };
  let best: { depth: number; rest: number[] } | null = null;
  for (let a = 0; a < posts.length; a++)
    for (let b = a + 1; b < posts.length; b++) {
      const dx = Math.abs(posts[a].x - posts[b].x);
      const dy = Math.abs(posts[a].y - posts[b].y);
      const vert = dx <= 30;
      const L = vert ? dy : dx;
      if ((!vert && dy > 30) || L < 1500) continue;
      // 柱の間の線が、端の 150mm を除いてぜんぶこの区画の中を通る
      let ok = true;
      for (let t = 150; t <= L - 150 && ok; t += 100) {
        const f = t / L;
        ok = lab({ x: posts[a].x + (posts[b].x - posts[a].x) * f, y: posts[a].y + (posts[b].y - posts[a].y) * f }) === l;
      }
      if (!ok) continue;
      const at = vert ? (posts[a].x + posts[b].x) / 2 : (posts[a].y + posts[b].y) / 2;
      const nm = vert ? name.x : name.y;
      if (Math.abs(nm - at) < 60) continue;
      const side = nm > at ? 1 : -1;
      const rest: number[] = [];
      let far = 0;
      for (const c of cells) {
        const v = ((vert ? c.x : c.y) - at) * side;
        if (v > 0) far = Math.max(far, v);
        else rest.push(c.i);
      }
      if (far < 350 || far > 1000 || L < far * 1.8 || (rest.length * res * res) / 1e6 < 2) continue;
      const onRest = doors.some((d) => ((vert ? d.x : d.y) - at) * side < 0 && lab(d) === l);
      const onCloset = doors.some((d) => ((vert ? d.x : d.y) - at) * side > 0 && lab(d) === l);
      if (!onRest || onCloset) continue;
      if (!best || far < best.depth) best = { depth: far, rest };
    }
  return best ? best.rest : null;
}
