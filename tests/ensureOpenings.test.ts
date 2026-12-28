// 戸が読めなかった図面を常識で補う（事例01 1101 時点プランの正解データから）
import { describe, it, expect } from 'vitest';
import type { Opening, Room, Wall } from '../src/core/types';
import { ensureOpenings, moveDoorsOffStairs } from '../src/parser/ensureOpenings';

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
let n = 0;
const wall = (x0: number, y0: number, x1: number, y1: number, exterior = false): Wall => ({ id: `W${++n}`, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: exterior ? 160 : 120, exterior });
const room = (name: string, type: Room['type'], poly: { x: number; y: number }[], extra: Partial<Room> = {}): Room => ({ id: name, name, type, polygon: poly, area: 10, labelPos: { x: (poly[0].x + poly[2].x) / 2, y: (poly[0].y + poly[2].y) / 2 }, ...extra });

describe('ensureOpenings', () => {
  it('戸の無い洋室・トイレには廊下との壁に戸を置き、トイレの戸は廊下側へ開く', () => {
    // 廊下 (0..910, 0..3640) | 洋室 (910..3640, 0..1820) / トイレ (910..1820, 1820..3640)
    const walls = [wall(0, 0, 3640, 0, true), wall(0, 3640, 3640, 3640, true), wall(0, 0, 0, 3640, true), wall(3640, 0, 3640, 3640, true), wall(910, 0, 910, 3640), wall(910, 1820, 3640, 1820)];
    const rooms = [room('廊下', 'hall', rect(0, 0, 910, 3640)), room('洋室', 'bedroom', rect(910, 0, 3640, 1820)), room('トイレ', 'toilet', rect(910, 1820, 1820, 3640))];
    const openings: Opening[] = [];
    const notes = ensureOpenings(walls, openings, rooms, 2);
    expect(openings.filter((o) => o.kind === 'door')).toHaveLength(2);
    const bed = openings.find((o) => o.t0 < 1820 && o.wallId === walls[4].id)!;
    const wc = openings.find((o) => o.t0 >= 1820 && o.wallId === walls[4].id)!;
    expect(bed).toBeTruthy();
    expect(wc).toBeTruthy();
    expect(wc.t1 - wc.t0).toBe(650);
    // 壁 x=910 の +n 側（n = (-uy, ux) = (-1, 0)）は廊下。トイレの戸は廊下へ、洋室の戸は洋室へ
    expect(wc.swingSide).toBe(1);
    expect(bed.swingSide).toBe(-1);
    expect(notes.join(' ')).toMatch(/洋室.*廊下との壁に戸/);
    expect(notes.join(' ')).toMatch(/トイレ/);
  });

  it('玄関とホールの間が壁で閉じていたら（上がり框の線が壁に読まれた）、框の位置に戸の無い開口を置く', () => {
    // 玄関 (0..1820, 0..1365) の下にホール (0..1820, 1365..3640)。境の y=1365 に 130 の壁が読まれていて戸が無い
    const walls = [wall(0, 0, 1820, 0, true), wall(0, 0, 0, 3640, true), wall(1820, 0, 1820, 3640, true), wall(0, 3640, 1820, 3640, true), wall(0, 1365, 1820, 1365)];
    const rooms = [room('玄関', 'entrance', rect(0, 0, 1820, 1365)), room('ホール', 'hall', rect(0, 1365, 1820, 3640))];
    const openings: Opening[] = [{ id: 'ent', wallId: walls[0].id, kind: 'entrance', t0: 450, t1: 1370, sill: 0, height: 2300 }];
    const notes = ensureOpenings(walls, openings, rooms, 1);
    const open = openings.find((o) => o.kind === 'open' && o.wallId === walls[4].id)!;
    expect(open).toBeTruthy();
    expect(open.t1 - open.t0).toBeGreaterThanOrEqual(1500);
    expect(notes.some((t) => /上がり框/.test(t))).toBe(true);
    // もう一度かけても増えない（開口があるので）
    const before = openings.length;
    ensureOpenings(walls, openings, rooms, 1);
    expect(openings.length).toBe(before);
  });

  it('戸がある部屋・壁なしでつながる部屋には足さない', () => {
    const walls = [wall(0, 0, 1820, 0, true), wall(0, 1820, 1820, 1820, true), wall(0, 0, 0, 1820, true), wall(1820, 0, 1820, 1820, true), wall(910, 0, 910, 1820)];
    const rooms = [room('ホール', 'hall', rect(0, 0, 910, 1820)), room('洋室', 'bedroom', rect(910, 0, 1820, 1820))];
    const openings: Opening[] = [{ id: 'd', wallId: walls[4].id, kind: 'door', t0: 500, t1: 1280, sill: 0, height: 2000 }];
    expect(ensureOpenings(walls, openings, rooms, 2)).toHaveLength(0);
    expect(openings).toHaveLength(1);
  });

  it('ビルトインガレージの外に面した長い辺にシャッター、玄関との間に戸、玄関に外戸', () => {
    // 玄関 (0..2730, 0..1820) の東に ガレージ (2730..9100, 0..6370)。玄関の北辺が外（道路側）
    const walls = [wall(0, 0, 9100, 0, true), wall(0, 0, 0, 1820, true), wall(0, 1820, 2730, 1820, true), wall(2730, 0, 2730, 6370), wall(2730, 6370, 9100, 6370, true), wall(9100, 0, 9100, 6370, true)];
    const rooms = [room('玄関', 'entrance', rect(0, 0, 2730, 1820)), room('車庫', 'garage', rect(2730, 0, 9100, 6370), { garageKind: 'builtin' })];
    const openings: Opening[] = [];
    const notes = ensureOpenings(walls, openings, rooms, 1);
    const sh = openings.filter((o) => o.kind === 'shutter');
    expect(sh.length).toBeGreaterThan(0);
    // 最も長い外周の辺（北 6,370 か南 6,370 か東 6,370）に置かれる
    expect(['W1', 'W5', 'W6'].some((id) => sh[0].wallId.startsWith(id))).toBe(true);
    const ent = openings.find((o) => o.kind === 'entrance')!;
    expect(ent).toBeTruthy();
    const door = openings.find((o) => o.kind === 'door' && o.wallId === walls[3].id);
    expect(door).toBeTruthy();
    expect(notes.some((t) => /シャッター/.test(t))).toBe(true);
    expect(notes.some((t) => /玄関ドア/.test(t))).toBe(true);
  });

  it('寝室に開いた収納（寝室との間に壁が 1 本も無い）には、反対側の壁に戸を補わない', () => {
    // 主寝室 (0..3640, 0..3185) の右に物入 (3640..4095, 1820..3185)。間は細い線だけで壁が無い。物入の右は LDK との壁（事例36 1 階）
    const walls = [wall(0, 0, 9100, 0, true), wall(0, 5460, 9100, 5460, true), wall(0, 0, 0, 5460, true), wall(9100, 0, 9100, 5460, true), wall(0, 3185, 4095, 3185), wall(4095, 0, 4095, 3185), wall(3640, 0, 3640, 1820)];
    const bed = room('主寝室', 'bedroom', rect(0, 0, 3640, 3185));
    const store = room('物入', 'storage', rect(3640, 1820, 4095, 3185));
    const ldk = room('ＬＤＫ', 'ldk', [{ x: 4095, y: 0 }, { x: 9100, y: 0 }, { x: 9100, y: 5460 }, { x: 0, y: 5460 }, { x: 0, y: 3185 }, { x: 4095, y: 3185 }]);
    const bedDoor: Opening = { id: 'bd', wallId: walls[4].id, kind: 'door', t0: 800, t1: 1580, sill: 0, height: 2000 };
    const openings: Opening[] = [bedDoor];
    const notes = ensureOpenings(walls, openings, [bed, store, ldk], 1);
    expect(openings).toHaveLength(1);
    expect(notes.some((t) => /物入/.test(t))).toBe(false);
    // 切り替えを切ると、今までどおり LDK との壁に戸を補う
    const g = globalThis as { __NO_OPEN_EDGE_ACCESS?: boolean };
    g.__NO_OPEN_EDGE_ACCESS = true;
    try {
      const ops2: Opening[] = [{ ...bedDoor }];
      const notes2 = ensureOpenings(walls, ops2, [bed, store, ldk], 1);
      expect(ops2.length).toBe(2);
      expect(notes2.some((t) => /物入.*ＬＤＫ/.test(t))).toBe(true);
    } finally {
      delete g.__NO_OPEN_EDGE_ACCESS;
    }
  });
  it('玄関が、壁を共有しない通路（框の先のホール）に壁の無い辺でつながっていれば、ほかのホールとの壁に開口を補わない', () => {
    // 玄関（土間）(1820..4550, 1820..3640) の上に、框の先のホール (1820..5460, 910..1820)。間に壁は無い（框の線だけ）。
    // 玄関の左は別のホール (0..1820, 0..3640) との壁（事例07: この壁に 1.3m の開口を補っていた）
    const walls = [wall(0, 0, 5460, 0, true), wall(0, 3640, 5460, 3640, true), wall(0, 0, 0, 3640, true), wall(5460, 0, 5460, 3640, true), wall(1820, 0, 1820, 3640), wall(1820, 910, 5460, 910), wall(4550, 1820, 4550, 3640)];
    const ent = room('玄関', 'entrance', rect(1820, 1820, 4550, 3640));
    const hall2 = room('ホール②', 'hall', rect(1820, 910, 5460, 1820));
    const hall1 = room('ホール', 'hall', rect(0, 0, 1820, 3640));
    const store = room('土間収納', 'storage', rect(4550, 1820, 5460, 3640));
    const entDoor: Opening = { id: 'ent', wallId: walls[1].id, kind: 'entrance', t0: 2500, t1: 3400, sill: 0, height: 2300 };
    const storeDoor: Opening = { id: 'sd', wallId: walls[6].id, kind: 'door', t0: 300, t1: 1080, sill: 0, height: 2000 };
    const openings: Opening[] = [entDoor, storeDoor];
    const notes = ensureOpenings(walls, openings, [ent, hall2, hall1, store], 1);
    expect(notes.some((t) => /上がり框の位置に開口/.test(t))).toBe(false);
    expect(openings.some((o) => o.wallId === walls[4].id)).toBe(false);
    // 框の先のホールとの間にも壁があれば（閉じた玄関）、今までどおり開口を補う
    const walls2 = [...walls, wall(1820, 1820, 4550, 1820)];
    const ops2: Opening[] = [{ ...entDoor }, { ...storeDoor }];
    const notes2 = ensureOpenings(walls2, ops2, [ent, hall2, hall1, store], 1);
    expect(notes2.some((t) => /上がり框の位置に開口/.test(t))).toBe(true);
  });

  it('中庭から入る玄関: 中庭に面した開き戸が玄関ドア。別の壁に玄関ドアを足さない', () => {
    // 中庭 (0..3640) | 玄関 (3640..5005, 0..1365)。玄関の上は外
    const mk = () => {
      const walls = [wall(3640, 0, 3640, 1365, true), wall(3640, 0, 5005, 0, true), wall(5005, 0, 5005, 1365), wall(3640, 1365, 5005, 1365)];
      const rooms = [room('中庭', 'balcony', rect(0, 0, 3640, 5460)), room('玄関', 'entrance', rect(3640, 0, 5005, 1365))];
      const openings: Opening[] = [{ id: 'd', wallId: walls[0].id, kind: 'door', t0: 200, t1: 1040, sill: 0, height: 2000 }];
      ensureOpenings(walls, openings, rooms, 1);
      return openings.filter((o) => o.kind === 'entrance');
    };
    expect(mk().map((o) => o.id)).toEqual(['d']);
    const g = globalThis as { __NO_COURT_ENTRANCE?: boolean };
    g.__NO_COURT_ENTRANCE = true;
    try {
      expect(mk().map((o) => o.id)).not.toEqual(['d']);
    } finally {
      delete g.__NO_COURT_ENTRANCE;
    }
  });

  it('補った戸の先が階段の段だったら、洗面脱衣室の側の壁へ移す。図面から読んだ戸・移す先の無い戸はそのまま', () => {
    // 階段 (0..3640, 0..910) の下に、浴室 (0..1820) と洗面脱衣室 (1820..3640)
    const run = (id: string, right: Room['type'] = 'washroom') => {
      const walls = [wall(0, 910, 3640, 910), wall(1820, 910, 1820, 2730), wall(0, 910, 0, 2730, true), wall(0, 2730, 3640, 2730, true), wall(3640, 910, 3640, 2730, true)];
      const rooms = [room('階段', 'stairs', rect(0, 0, 3640, 910)), room('シャワー', 'bath', rect(0, 910, 1820, 2730)), room('となり', right, rect(1820, 910, 3640, 2730))];
      const openings: Opening[] = [{ id: `${walls[0].id}${id}`, wallId: walls[0].id, kind: 'door', t0: 500, t1: 1150, sill: 0, height: 2000 }];
      moveDoorsOffStairs(walls, openings, rooms, 2);
      expect(openings).toHaveLength(1);
      return walls.findIndex((w) => w.id === openings[0].wallId);
    };
    expect(run('-A1')).toBe(1);
    expect(run('-O1')).toBe(0);
    expect(run('-A1', 'storage')).toBe(0);
    const g = globalThis as { __NO_STAIR_DOOR_MOVE?: boolean };
    g.__NO_STAIR_DOOR_MOVE = true;
    try {
      expect(run('-A1')).toBe(0);
    } finally {
      delete g.__NO_STAIR_DOOR_MOVE;
    }
  });

  it('戸の無い「〇〇コーナー」「〇〇スペース」には、戸でなく建具の無い開口を置く', () => {
    const walls = [wall(0, 0, 5460, 0, true), wall(0, 3640, 5460, 3640, true), wall(0, 0, 0, 3640, true), wall(5460, 0, 5460, 3640, true), wall(3640, 0, 3640, 3640)];
    for (const [name, kind] of [['タタミコーナー', 'open'], ['和室', 'door']] as const) {
      const openings: Opening[] = [];
      ensureOpenings(walls, openings, [room('LDK', 'ldk', rect(0, 0, 3640, 3640)), room(name, 'japanese', rect(3640, 0, 5460, 3640))], 2);
      expect(openings.map((o) => o.kind)).toEqual([kind]);
    }
  });
});

describe('ensureOpenings: 浴室の戸の相手', () => {
  it('浴室の戸が読めないとき、脱衣室とランドリーの両方に接していれば、脱衣室との壁に置く', () => {
    // 脱衣室 (0..1365, 0..1820) | 浴室 (1365..3185, 0..1820)、下にランドリー (0..3185, 1820..3640)
    const walls = [wall(0, 0, 3185, 0, true), wall(3185, 0, 3185, 3640, true), wall(0, 3640, 3185, 3640, true), wall(0, 0, 0, 3640, true), wall(1365, 0, 1365, 1820), wall(0, 1820, 3185, 1820)];
    const rooms = [room('浴室', 'bath', rect(1365, 0, 3185, 1820)), room('ランドリー', 'washroom', rect(0, 1820, 3185, 3640)), room('脱衣室', 'washroom', rect(0, 0, 1365, 1820))];
    const openings: Opening[] = [];
    const notes = ensureOpenings(walls, openings, rooms, 2);
    expect(notes.some((t) => /浴室.*脱衣室との壁/.test(t))).toBe(true);
    expect(openings.some((o) => o.wallId === walls[4].id)).toBe(true);
  });
});

describe('玄関ドアは 1 つ', () => {
  it('ポーチに面した玄関に玄関ドアを補ったら、ホールへ入るもう 1 つの外の戸は勝手口にする（玄関ドアは 1 つ）', () => {
    // ポーチ (0..1365, 0..1365) | 玄関 (1365..2730, 0..1365)、下にホール (0..2730, 1365..3640)。ホールの西の外壁に開き戸
    const walls = [wall(1365, 0, 1365, 1365), wall(0, 1365, 2730, 1365), wall(0, 1365, 0, 3640, true), wall(2730, 0, 2730, 3640, true), wall(1365, 0, 2730, 0, true)];
    const rooms = [room('ポーチ', 'porch', rect(0, 0, 1365, 1365)), room('玄関', 'entrance', rect(1365, 0, 2730, 1365)), room('ホール', 'hall', rect(0, 1365, 2730, 3640))];
    const run = () => {
      const openings: Opening[] = [
        { id: 'hall', wallId: walls[2].id, kind: 'entrance', t0: 600, t1: 1320, sill: 0, height: 2200 },
        { id: 'porch', wallId: walls[0].id, kind: 'door', t0: 300, t1: 1200, sill: 0, height: 2000 },
      ];
      ensureOpenings(walls, openings, rooms, 1);
      return openings;
    };
    const o = run();
    expect(o.filter((x) => x.kind === 'entrance').map((x) => x.id)).toEqual(['porch']);
    expect(o.find((x) => x.id === 'hall')).toMatchObject({ kind: 'door', service: true });
    const g = globalThis as { __NO_ONE_ENTRANCE?: boolean };
    g.__NO_ONE_ENTRANCE = true;
    try {
      expect(run().filter((x) => x.kind === 'entrance')).toHaveLength(2);
    } finally {
      delete g.__NO_ONE_ENTRANCE;
    }
  });
});
