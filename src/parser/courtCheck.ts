/**
 * 「上の階に床が無く、まわりが窓の多い、室名の無い区画」を中庭と読む前の確かめ。
 * 同じ形は、下屋のキッチン・ダイニング（室名は LDK の側に 1 つだけ）でも起きる。面積表があれば、
 * 屋外にしたときと室内のままのときの床面積を比べて、屋外にすると表から遠ざかるなら室内とみる。
 * 帖数に足りない部屋（「LDK 36 帖」の残り）を、ちょうど埋める区画も室内とみる。
 *
 * 切り替え: globalThis.__NO_COURT_INDOOR
 */
import { excludedFromFloorArea, type Room } from '../core/types';

/** 帖数に 15% 以上足りない部屋に、この区画を足すとぴったり（6% 以内）になるか */
const completes = (own: number, add: number, tatami: number | undefined) => {
  const want = (tatami ?? 0) * 1.62;
  return want > 0 && own < want * 0.85 && Math.abs(own + add - want) <= want * 0.06;
};

/** @param tatamiOf 部屋ごとの図面の帖数
 *  @param tableM2 面積表のその階の床面積（㎡）。無ければ判断しない（false） */
export function courtIsIndoor(rooms: Pick<Room, 'type' | 'area'>[], room: Pick<Room, 'type' | 'area'>, tableM2: number | undefined, tatamiOf?: (i: number) => number | undefined): boolean {
  if ((globalThis as { __NO_COURT_INDOOR?: boolean }).__NO_COURT_INDOOR) return false;
  if (tatamiOf && rooms.some((r, i) => completes(r.area, room.area, tatamiOf(i)))) return true;
  if (!tableM2) return false;
  const sum = rooms.reduce((s, r) => s + (excludedFromFloorArea(r.type) ? 0 : r.area), 0);
  const as = Math.abs(sum - tableM2);
  const out = Math.abs(sum - room.area - tableM2);
  return as < out && as <= tableM2 * 0.06;
}
