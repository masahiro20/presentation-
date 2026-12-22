// 2 階以上の「中庭」「テラス」の防水: 名前ではなく真下で決める。真下が部屋（屋根として働く床）なら防水・施工面積に数え、
// 真下が地面の庭・何も無い所なら数えない（すのこ・デッキで水を落とせる）
import { afterEach, describe, expect, it } from 'vitest';
import { takeoff } from '../src/estimate/areas';
import type { BuildingModel, Floor, Room, Vec2 } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
let seq = 0;
const room = (name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room => ({ id: `r${seq++}`, name, type, polygon: rect(x0, y0, x1, y1), labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, area: ((x1 - x0) * (y1 - y0)) / 1e6 });
const floor = (level: number, outline: Vec2[][], rooms: Room[]): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, outline, rooms, walls: [], openings: [], stairs: [] });
const OPTS = { grade: 'P' as const, eavesMm: 100, pitch: 0.5, roofType: 'shed' as const, solido: 'none' as const };

/** 1 階 10 × 8 m（LDK。below = 'garden' のときは右の 4 × 4 m が地面の庭）。2 階は左 6 m が洋室、右上 4 × 4 m が屋外の床（名前は name） */
function house(name: string, below: 'room' | 'garden' | 'none'): BuildingModel {
  const f1Rooms = below === 'room' ? [room('LDK', 'ldk', 0, 0, 10000, 8000)] : [room('LDK', 'ldk', 0, 0, 6000, 8000), ...(below === 'garden' ? [room('庭', 'balcony', 6000, 0, 10000, 4000)] : [])];
  const f1 = floor(1, [below === 'room' ? rect(0, 0, 10000, 8000) : rect(0, 0, 6000, 8000)], f1Rooms);
  const f2 = floor(2, [rect(0, 0, 6000, 8000)], [room('洋室', 'bedroom', 0, 0, 6000, 8000), room(name, 'balcony', 6000, 0, 10000, 4000)]);
  return { name: 't', floors: [f1, f2], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } };
}

afterEach(() => {
  delete (globalThis as { __NO_COURT_DECK_WATERPROOF?: boolean }).__NO_COURT_DECK_WATERPROOF;
});

describe('2 階以上の中庭・テラスの防水', () => {
  it('真下が部屋なら、名前が「中庭」「テラス」でも防水（バルコニー面積）と施工面積に数える', () => {
    for (const name of ['中庭', 'テラス', 'ルーフテラス']) {
      const a = takeoff(house(name, 'room'), OPTS);
      expect(a.balconyArea, name).toBeCloseTo(16, 1);
    }
    const withDeck = takeoff(house('中庭', 'room'), OPTS);
    const plain = takeoff(house('バルコニー', 'room'), OPTS);
    expect(withDeck.constArea).toBeCloseTo(plain.constArea, 2);
  });
  it('真下が地面の庭・何も無い所なら、今までどおり数えない', () => {
    expect(takeoff(house('中庭', 'garden'), OPTS).balconyArea).toBe(0);
    expect(takeoff(house('テラス', 'none'), OPTS).balconyArea).toBe(0);
  });
  it('名前が「バルコニー」の床は、真下にかかわらず今までどおり数える', () => {
    expect(takeoff(house('バルコニー', 'none'), OPTS).balconyArea).toBeCloseTo(16, 1);
    expect(takeoff(house('バルコニー', 'room'), OPTS).balconyArea).toBeCloseTo(16, 1);
  });
  it('決まりを切ると、名前に「中庭」が付くだけで入らない（直す前）', () => {
    (globalThis as { __NO_COURT_DECK_WATERPROOF?: boolean }).__NO_COURT_DECK_WATERPROOF = true;
    expect(takeoff(house('中庭', 'room'), OPTS).balconyArea).toBe(0);
  });
});
