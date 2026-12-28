/**
 * 天井高の注記（CH）を、3D で使う高さ（その階の床 FL からの高さ）にそろえる。
 *
 * 図面の CH は「その部屋の床から」の高さ。玄関の「CH=2650 <FL-150>」は、隣のホールの「CH=2500」と同じ高さの天井を言っている
 * （2650 − 150 = 2500。小上がりの「CH=2093.4 (FL+406.6)」も 2500）。一方 Room.ceilingHeight は FL からの高さとして使うので、
 * そのまま入れると、玄関の天井だけ 150 高く、小上がりの天井は 400 低くなる。
 *
 * globalThis.__NO_CH_OWN_FLOOR / __NO_FLOOR_CH = true で元の動き
 */
import { isDomaRoom, OUTDOOR_TYPES, roomFloorOffsetMm, type HeightNote, type Room } from '../core/types';

const on = (k: string) => !(globalThis as Record<string, unknown>)[`__NO_${k}`];
const indoor = (r: Room) => r.type !== 'void' && r.type !== 'stairs' && !OUTDOOR_TYPES.includes(r.type);

/** 面積でいちばん広い天井高（床の段差の無い部屋だけ） */
function mainCeiling(rooms: Room[]): { ch: number; area: number; noted: number; all: number } | null {
  const by = new Map<number, number>();
  let noted = 0;
  let all = 0;
  for (const r of rooms) {
    if (!indoor(r)) continue;
    all += r.area;
    if (!r.ceilingHeight || roomFloorOffsetMm(r) !== 0) continue;
    noted += r.area;
    by.set(r.ceilingHeight, (by.get(r.ceilingHeight) ?? 0) + r.area);
  }
  const top = [...by].sort((a, b) => b[1] - a[1])[0];
  return top ? { ch: top[0], area: top[1], noted, all } : null;
}

/** noted = 図面の注記で天井高を入れた部屋（ほかの所で決めた高さは触らない） */
export function ceilingsFromFloor(rooms: Room[], notes: HeightNote[]): string[] {
  if (!on('CH_OWN_FLOOR')) return [];
  const main = mainCeiling(rooms);
  const out: string[] = [];
  const drawn = (r: Room) => notes.some((n) => n.kind === 'level' && n.state === 'applied' && n.rooms?.some((q) => Math.hypot(q.x - r.labelPos.x, q.y - r.labelPos.y) < 1));
  for (const r of rooms) {
    if (!r.ceilingHeight || !indoor(r)) continue;
    const off = roomFloorOffsetMm(r);
    if (!off) continue;
    const was = r.ceilingHeight;
    let v = was + off;
    // 床の高さの書いていない玄関・土間（段差は仮の値）: まわりの天井より 100〜250 高い CH は、段差のぶん。まわりの天井にそろえ、段差もその差にする
    if (!drawn(r) && isDomaRoom(r) && r.floorOffset == null) {
      if (!main || was - main.ch < 100 || was - main.ch > 250) continue;
      v = main.ch;
      r.floorOffset = main.ch - was;
    }
    // 小上がり・ヌックの「CH」が 1FL からの高さで書いてあるとき（足すとまわりの天井を大きく超える）は、そのまま
    if (off > 0 && main && v > main.ch + 150 && was <= main.ch + 20) continue;
    r.ceilingHeight = v;
    out.push(`${r.name}: CH ${was}（床 ${off > 0 ? '+' : ''}${off}）→ FL から ${v}`);
  }
  return out;
}

/**
 * 階の天井高（文字の無い部屋・物入・窓と戸の上端の基準）。その階の部屋の広さの半分以上に CH が書いてあり、
 * その 6 割以上が同じ高さのとき、その高さ。無ければ標準の 2400
 */
export function floorCeilingOf(rooms: Room[], fallback: number): number {
  if (!on('FLOOR_CH')) return fallback;
  const m = mainCeiling(rooms);
  if (!m || m.ch < 2100 || m.ch > 2750 || m.noted < m.all * 0.5 || m.area < m.noted * 0.6) return fallback;
  return m.ch;
}
