import type { RoomType } from '../core/types';

/**
 * 玄関まわりの、名前の無い区画を戸のつながりで決める。
 *
 * 「玄関の隣の小さな区画はシューズクローク」という推定は、玄関の土間に高さ（-180）しか書いていない図面と、
 * 屋根のあるポーチを線で囲んだ図面で外れ、玄関の無い家・玄関戸の外が収納の家になっていた。
 * - 外へ出る戸があり、隣が「玄関ホール」で、ほかに玄関の土間が無い → その区画が玄関
 * - 「玄関」に外へ出る戸が 1 つも無く、開き戸でその区画へ出て、ほかの部屋への戸が無い → その区画は戸の外（ポーチ）
 *
 * 切り替え: globalThis.__NO_NAMELESS_ENTRY
 */
export interface EntryDoor {
  kind: string;
  width: number;
  /** 戸の両側の区画の番号。0 = 家の外 */
  sides: [number, number];
}

export interface EntryRoom {
  label: number;
  name: string;
  type: RoomType;
  area: number;
  /** 室名の無い区画か */
  nameless: boolean;
  /** 隣の区画の番号 */
  neighbors: number[];
}

export function guessNamelessEntry(rooms: EntryRoom[], doors: EntryDoor[]): { label: number; as: 'entrance' | 'porch' }[] {
  if ((globalThis as { __NO_NAMELESS_ENTRY?: boolean }).__NO_NAMELESS_ENTRY) return [];
  const usable = doors.filter((d) => ['door', 'entrance', 'sliding'].includes(d.kind) && d.width >= 650);
  const between = (a: number, b: number) => usable.filter((d) => (d.sides[0] === a && d.sides[1] === b) || (d.sides[0] === b && d.sides[1] === a));
  const nameless = rooms.filter((r) => r.nameless && r.area >= 1.2 && r.area <= 8);
  const entries = rooms.filter((r) => !r.nameless && r.type === 'entrance');
  const floors = entries.filter((r) => !/ホール/.test(r.name));
  if (!floors.length) {
    const halls = new Set(entries.map((r) => r.label));
    const cand = nameless.filter((r) => between(r.label, 0).length > 0 && r.neighbors.some((n) => halls.has(n)));
    return cand.length === 1 ? [{ label: cand[0].label, as: 'entrance' }] : [];
  }
  // 名前のあるポーチ・外の戸があれば、玄関の外はもう分かっている
  if (floors.length !== 1 || rooms.some((r) => !r.nameless && r.type === 'porch')) return [];
  const g = floors[0];
  if (between(g.label, 0).length) return [];
  // ほかの部屋への戸もある区画は、玄関の先のホール
  const onward = (r: EntryRoom) => usable.some((d) => d.sides.includes(r.label) && d.sides.some((x) => x !== r.label && x !== g.label && x !== 0));
  const cand = nameless.filter((r) => between(r.label, g.label).some((d) => d.kind !== 'sliding') && !onward(r));
  return cand.length === 1 ? [{ label: cand[0].label, as: 'porch' }] : [];
}
