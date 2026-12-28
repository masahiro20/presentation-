/**
 * 方眼の作り直し（parser/assemble.ts の rebuildFloor）＋「作り直しのくせ」の記録。
 *
 * 方眼は 1 か所触るたびに、その階の壁と部屋名の札から部屋を作り直す。作り直した部屋の合計は、読み取りのときと少し違う
 * （部屋名を 1 つ直しただけで 1〜2㎡、階によっては 5㎡ 以上。上の階の「階段室の吹抜」の数え方が変わることもある）。
 * この差を「設計を変えた分」と数えると、部屋名を直しただけで延床が図面の面積表から外れ、見積まで動く。
 * そこで、設計を変えていない差（くせ）を Floor.areaDrift にため、延床の計算（core/floorArea.ts）で引き戻す:
 *  - 壁・階段・札の区分が前と同じ作り直し（部屋名の直し・窓や戸・天井高 など）: 前後の差はすべてくせ
 *  - 形を変えた最初の作り直し（まだ読み取りのままの階）: 開いたときの階を何も変えずに作り直した差がくせ（残りが形を変えた分）
 *  - それ以降の形を変えた作り直し: 前後の差はすべて形を変えた分
 * globalThis.__NO_AREA_DRIFT = true で記録しない（元の動き）。
 */
import { addAreaDrift, areaCountOf, areaDesignSignature, builtinGarageArea, floorAreaOf } from '../core/floorArea';
import { keepRebuilt } from '../core/asRead';
import type { BuildingModel, Floor, Room, Vec2 } from '../core/types';
import { rebuildFloor, type RoomLabel } from '../parser/assemble';
import { classifyRoomName } from '../parser/labels';

/** 方眼が階ごとに持つ作業用の写し（planEditor の FloorWork と同じ形） */
export interface RebuildWork {
  floor: Floor;
  labels: RoomLabel[];
  removed: { a: Vec2; b: Vec2 }[];
  original: Room[];
}

/** 方眼を開いたときの階（まだ何も変えていない状態）。形を変えた最初の作り直しで、くせを量る基準にする */
export interface OpenedFloor {
  floor: Floor;
  labels: RoomLabel[];
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** 開いたときの階を、何も変えずに作り直した結果。元に戻してまた形を変えるたびに同じ計算をしないように覚えておく（__NO_OPENED_MEMO で切る） */
const openedMemo = new WeakMap<Floor, { key: string; floor: Floor }>();
function rebuiltAsOpened(opened: OpenedFloor, northAngleDeg: number): Floor {
  const key = JSON.stringify([opened, northAngleDeg]);
  const hit = openedMemo.get(opened.floor);
  if (hit?.key === key && !(globalThis as { __NO_OPENED_MEMO?: boolean }).__NO_OPENED_MEMO) return hit.floor;
  const floor = rebuildFloor(clone(opened.floor), clone(opened.labels), northAngleDeg, [], { rooms: clone(opened.floor.rooms), removed: [] });
  openedMemo.set(opened.floor, { key, floor });
  return floor;
}

/** 床面積に効く設計の指紋（壁・階段・札の区分）。作り直しの前後で比べる */
export function workSignature(floor: Floor, labels: RoomLabel[]): string {
  return areaDesignSignature(
    floor,
    labels.map((l) => ({ x: l.x, y: l.y, type: l.type ?? classifyRoomName(l.name), garageKind: l.garageKind })),
  );
}

/**
 * 階を作り直し、くせを areaDrift にためる。
 * @param work 操作を当てた後の階（部屋はまだ前のまま）
 * @param floors いまの全部の階（work.floor を含む。上下の階の数え方を見る）
 * @param prevSig 操作の前の指紋（開いたとき・前の作り直しの後・元に戻した後に workSignature で取ったもの）
 * @param opened 開いたときのこの階（無ければ、形を変えた最初の作り直しのくせは量れないので 0 とする）
 */
export function rebuildFloorTracked(o: { work: RebuildWork; floors: Floor[]; northAngleDeg: number; warnings?: string[]; prevSig?: string; opened?: OpenedFloor | null; report?: BuildingModel['report'] }): { floor: Floor; sig: string } {
  const { work, floors } = o;
  const keep = { rooms: work.original, removed: work.removed };
  // 読み違いの記録（core/readingRecord.ts）: 作り直しで動いただけの部屋を、人の直しと数えないための控え
  const opened = o.opened;
  if (opened) keepRebuilt(o.report?.asRead, work.floor.level, opened.floor, () => rebuiltAsOpened(opened, o.northAngleDeg));
  if ((globalThis as { __NO_AREA_DRIFT?: boolean }).__NO_AREA_DRIFT) {
    const nf = rebuildFloor(work.floor, work.labels, o.northAngleDeg, o.warnings ?? [], keep);
    return { floor: nf, sig: workSignature(nf, work.labels) };
  }
  const lv = work.floor.level;
  const up = floors.find((f) => f.level === lv + 1);
  const withL = (x: Floor) => floors.map((f) => (f.level === lv ? x : f));
  const had = work.floor.areaDrift;
  // 前の版で保存したプロジェクト（読み込んだときの床面積が残っていない）: 開いたときの値を基準にする
  if (o.report?.areaTable && o.report.areaCountAtRead?.[lv] == null && o.opened) {
    o.report.areaCountAtRead = { ...(o.report.areaCountAtRead ?? {}), [lv]: areaCountOf(withL(o.opened.floor))[lv] };
  }
  // 量るもの: その階の床面積・すぐ上の階の床面積（階段室の吹抜の数え方がこの階で決まる）・その階の車庫
  const measure = (x: Floor) => {
    const all = withL(x);
    return { self: floorAreaOf(x, all), upper: up ? floorAreaOf(up, all) : 0, garage: builtinGarageArea(x) };
  };
  const sub = (a: ReturnType<typeof measure>, b: ReturnType<typeof measure>) => ({ self: a.self - b.self, upper: a.upper - b.upper, garage: a.garage - b.garage });
  const pre = measure(work.floor);
  const sigIn = workSignature(work.floor, work.labels);
  const nf = rebuildFloor(work.floor, work.labels, o.northAngleDeg, o.warnings ?? [], keep);
  let d = { self: 0, upper: 0, garage: 0 };
  if (o.prevSig != null && o.prevSig === sigIn) {
    // 形を変えていない作り直し: 前後の差はすべてくせ
    d = sub(measure(nf), pre);
  } else if (!had && o.opened) {
    // 形を変えた最初の作り直し: 開いたときの階を何も変えずに作り直して、くせだけを量る
    try {
      const b = rebuiltAsOpened(o.opened, o.northAngleDeg);
      d = sub(measure(b), measure(o.opened.floor));
    } catch {
      /* 量れなければ 0（形を変えた分に、くせが混ざる） */
    }
  }
  addAreaDrift(nf, had, d);
  return { floor: nf, sig: workSignature(nf, work.labels) };
}
