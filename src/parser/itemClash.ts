/**
 * 図面から読んだ設備どうし・階段との取り合いで、あり得ない読みを外す（どれも、もう一方の根拠のほうが強いときだけ）。
 *  1. ×印の四角（洗濯機）と同じ所に重なる、輪郭の大きさだけで当てた洗面台 → 洗面台を外す（洗濯機の上の棚の線と合わさって台に見えたもの）
 *  2. 階段の段の上に載る、輪郭の大きさだけで当てた洗面台・造作台 → 外す（昇り口の段の四角を台と読んだもの）
 * 元に戻す切り替え: globalThis.__NO_ITEM_CLASH
 */
import type { Floor, FurnitureItem, Stair } from '../core/types';

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 設備の占める範囲。x,y は背面の中央、rot は部屋側の向き（0 = 下向き） */
function footprint(it: Pick<FurnitureItem, 'x' | 'y' | 'rot' | 'w'>, depth: number): Box {
  const a = (it.rot * Math.PI) / 180;
  const inward = { x: -Math.sin(a), y: Math.cos(a) };
  const half = ((it.w ?? 0.8) * 1000) / 2;
  const c = { x: it.x + (inward.x * depth) / 2, y: it.y + (inward.y * depth) / 2 };
  const hx = Math.abs(inward.y) * half + (Math.abs(inward.x) * depth) / 2;
  const hy = Math.abs(inward.x) * half + (Math.abs(inward.y) * depth) / 2;
  return { minX: c.x - hx, maxX: c.x + hx, minY: c.y - hy, maxY: c.y + hy };
}
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
const areaOf = (b: Box) => (b.maxX - b.minX) * (b.maxY - b.minY);
/** 輪郭の大きさだけで当てたもの（記号の辞書・台の輪郭） */
const guessed = (it: FurnitureItem) => /^p[cj]\d/.test(it.id);

export function dropItemClashes(floors: Floor[]): void {
  if ((globalThis as { __NO_ITEM_CLASH?: boolean }).__NO_ITEM_CLASH) return;
  floors.forEach((f, i) => {
    if (!f.planItems?.length) return;
    // この階の階段と、上の階の図の降りる階段（下の階の図では切断線の先が描かれない）
    const stairs: Stair[] = [...f.stairs, ...(floors[i + 1]?.level === f.level + 1 ? floors[i + 1].stairs.filter((s) => !s.goesUp) : [])];
    const washers = f.planItems.filter((it) => it.kind === 'washer' && it.id.startsWith('px')).map((it) => footprint(it, (it.w ?? 0.7) * 1000));
    f.planItems = f.planItems.filter((it) => {
      if (!guessed(it) || (it.kind !== 'washstand' && it.kind !== 'builtin')) return true;
      const box = footprint(it, it.kind === 'builtin' ? (it.d ?? 0.45) * 1000 : 550);
      if (it.kind === 'washstand' && washers.some((w) => overlap(w, box) >= areaOf(w) * 0.5)) return false;
      const room = f.rooms.find((r) => r.id === it.roomId);
      return !((room?.type === 'hall' || room?.type === 'stairs') && stairs.some((s) => overlap(s, box) >= areaOf(box) * 0.7));
    });
  });
}
