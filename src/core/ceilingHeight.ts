/**
 * 部屋の天井高の見せ方・入れ方。図面の CH は「その部屋の床から」の高さなので、画面で見せる値・打ち込む値もそれにそろえる。
 * 中の持ち方（Room.ceilingHeight）は、その階の床 FL からの高さのまま（玄関の床が −150 なら、CH2650 は 2500 で持つ）
 */
import { roomFloorOffsetMm, type Floor, type Room, type RoomType } from './types';

type OffsetRoom = { type: RoomType; name?: string; floorOffset?: number };

/** FL からの高さ → その部屋の床からの高さ（CH） */
export const chFromFl = (r: OffsetRoom | null | undefined, fl: number): number => Math.round(fl - roomFloorOffsetMm(r));
/** その部屋の床からの高さ（CH） → FL からの高さ */
export const flFromCh = (r: OffsetRoom | null | undefined, ch: number): number => Math.round(ch + roomFloorOffsetMm(r));

/** その部屋の CH（個別の高さが無ければ、階の天井から） */
export const roomCh = (f: Pick<Floor, 'ceilingHeight'>, r: Room): number => chFromFl(r, r.ceilingHeight ?? f.ceilingHeight);

/** 部屋の CH を入れる。階の天井と同じ高さになるなら、個別の高さは持たない */
export function setRoomCh(f: Pick<Floor, 'ceilingHeight'>, r: Room, ch: number): void {
  const v = flFromCh(r, ch);
  if (v === f.ceilingHeight) delete r.ceilingHeight;
  else r.ceilingHeight = v;
}

/**
 * 高天井（2,500 からの差）を数える高さ。FL からと、部屋の床からの、低い方。
 * 玄関（床が下がる分だけ CH が大きい）も、小上がり（FL からは高いが CH は低い）も、高天井ではない
 */
export const highCeilingBasis = (f: Pick<Floor, 'ceilingHeight'>, r: Room): number => Math.min(r.ceilingHeight ?? f.ceilingHeight, roomCh(f, r));
