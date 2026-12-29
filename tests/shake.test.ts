/** 揺さぶりテスト: 作り物の図面を 90 度回す・左右反転・70% に縮小・1 度傾けても、読みが変わらない（道具は scripts/audit/shake.ts） */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { compareSketch, countSketch, readShaken, shakeMatrix, SHAKES, SHAKE_WORD, type Sketch } from '../scripts/audit/shake';
import { parseFloorPlanPdf } from '../src/parser';

const dir = path.resolve(__dirname, '../node_modules/pdfjs-dist');
const parse = (lib: unknown) =>
  parseFloorPlanPdf(new Uint8Array(readFileSync(path.resolve(__dirname, '../samples/sample_house_A3.pdf'))), lib as never, {
    cMapUrl: path.join(dir, 'cmaps') + '/',
    standardFontDataUrl: path.join(dir, 'standard_fonts') + '/',
  } as never);

/** 今の読みで変わる項目の数（増えたら、向きや大きさに弱い読み方が入ったということ。減ったら数字を下げる） */
const KNOWN: Record<(typeof SHAKES)[number], number> = { rot90: 0, mirror: 2, small: 0, tilt: 11 };

describe('揺さぶりテスト（作り物の図面）', async () => {
  const base = await readShaken(parse, pdfjs, null);
  it('元の読みに、部屋・戸・窓・階段がある', () => {
    expect(base.floors.map((f) => f.level)).toEqual([1, 2]);
    expect(countSketch(base)).toBeGreaterThan(30);
  });
  for (const k of SHAKES)
    it(`${SHAKE_WORD[k]}: 変わる項目が今より増えない`, async () => {
      const changes = compareSketch(base, await readShaken(parse, pdfjs, k));
      expect(changes.length, JSON.stringify(changes.map((c) => [c.level, c.what, c.how, c.stage, c.name]))).toBeLessThanOrEqual(KNOWN[k]);
    });
});

describe('比べ方', () => {
  const sq = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const wall = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 } });
  const make = (): Sketch => ({
    mmPerPt: 35,
    floors: [
      {
        level: 1,
        walls: [wall(0, 0, 6000, 0), wall(6000, 0, 6000, 3000), wall(6000, 3000, 0, 3000), wall(0, 3000, 0, 0), wall(3000, 0, 3000, 3000)],
        rooms: [{ name: '洋室', polygon: sq(0, 0, 3000, 3000) }, { name: '納戸', polygon: sq(3000, 0, 3000, 3000) }],
        openings: [{ kind: 'door', a: { x: 3000, y: 500 }, b: { x: 3000, y: 1300 } }],
        stairs: [],
        items: [],
      },
    ],
  });
  it('同じなら 0 件', () => expect(compareSketch(make(), make())).toEqual([]));
  it('名前だけ・戸だけ・壁・縮尺の違いを、手前の段に分ける', () => {
    const name = make();
    name.floors[0].rooms[1].name = '収納';
    expect(compareSketch(make(), name).map((c) => c.stage)).toEqual(['部屋の名前']);
    const door = make();
    door.floors[0].openings = [];
    expect(compareSketch(make(), door).map((c) => [c.what, c.stage])).toEqual([['戸', '窓・戸']]);
    const wallGone = make();
    wallGone.floors[0].walls.pop();
    wallGone.floors[0].openings = [];
    wallGone.floors[0].rooms = [{ name: '洋室', polygon: sq(0, 0, 6000, 3000) }];
    const gone = compareSketch(make(), wallGone).filter((c) => c.what === '戸' || c.name === '納戸');
    expect(gone.map((c) => c.stage)).toEqual(['壁', '壁']);
    const scale = make();
    scale.mmPerPt = 50;
    scale.floors[0].openings = [];
    expect(compareSketch(make(), scale).map((c) => c.stage)).toEqual(['縮尺']);
  });
  it('階の順番だけが入れ替わった読みは、全部「階」の段', () => {
    const two = make();
    two.floors.push({ level: 2, walls: [wall(0, 0, 9000, 0), wall(9000, 0, 9000, 2000), wall(9000, 2000, 0, 2000), wall(0, 2000, 0, 0)], rooms: [{ name: '寝室', polygon: sq(0, 0, 9000, 2000) }], openings: [], stairs: [], items: [] });
    const swap: Sketch = { mmPerPt: 35, floors: [{ ...two.floors[1], level: 1 }, { ...two.floors[0], level: 2 }] };
    expect(new Set(compareSketch(two, swap).map((c) => c.stage))).toEqual(new Set(['階']));
  });
  it('動かした紙の角は、紙の中に戻る', () => {
    const m = shakeMatrix('rot90', 1191, 842);
    expect([m[0] * 0 + m[2] * 842 + m[4], m[1] * 0 + m[3] * 842 + m[5]]).toEqual([0, 0]);
  });
});
