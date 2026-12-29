import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { NICHE_HEIGHT, NICHE_SILL, parseNicheLabel, readNicheMarks, recessBoxes } from '../src/parser/nicheMarks';
import { nichesOn } from '../src/core/niche';
import { buildNiche } from '../src/scene/niche3d';
import type { Floor, Opening, Wall } from '../src/core/types';

const g = globalThis as { __NO_NICHE_MARKS?: boolean };
afterEach(() => { delete g.__NO_NICHE_MARKS; });
const s = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 } });
const wall: Wall = { id: 'w', a: { x: 0, y: 1000 }, b: { x: 4000, y: 1000 }, thickness: 130, exterior: false } as Wall;
// 部屋は壁の下（y の小さい側）。くぼみ 1200 × 104、奥の線のすぐ外に、12 ずつ長い仕上げの線
const recess = [s(1000, 940, 2200, 940), s(1000, 1044, 2200, 1044), s(988, 1056, 2212, 1056)];
const label = { str: 'ニッチ', x: 1600, y: 900, size: 100 };
const hole: Opening = { id: 'o', wallId: 'w', kind: 'open', t0: 980, t1: 2220, sill: 0, height: 2000 };

describe('ニッチ', () => {
  it('注記の値。扉・ふかし壁・感想の文は除く', () => {
    expect(parseNicheLabel(['TVニッチ FL+800', 'W1350 H750 D120'])).toEqual({ sill: 800, height: 750 });
    expect(parseNicheLabel(['ニッチ'])).toEqual({});
    for (const t of ['ニッチ+扉', 'フカシ壁+ニッチ', 'R壁を使ったニッチが素敵です', '可動棚']) expect(parseNicheLabel([t])).toBeNull();
  });
  it('奥の線だけが、外に少し長い線を伴う。その反対側が開いた側', () => {
    expect(recessBoxes(recess)).toEqual([{ o: 'h', lo: 1000, hi: 2200, mouth: 940, back: 1044 }]);
    expect(recessBoxes(recess.slice(0, 2))).toEqual([]);
  });
  it('くぼみの所の素通しの開口を取り消してニッチにし、高さが無ければ仮の高さで要確認', () => {
    const r = readNicheMarks([label], recess, [wall], [hole], 1);
    expect(r.openings).toEqual([]);
    expect(r.niches).toMatchObject([{ depth: 104, sill: NICHE_SILL, height: NICHE_HEIGHT, guess: true, dir: { x: 0, y: 1 } }]);
    expect(r.notes).toMatchObject([{ kind: 'niche', state: 'ask' }]);
  });
  it('窓・戸と重なる所・線の無い注記・離れた注記・止めたときは、何もしない', () => {
    expect(readNicheMarks([label], recess, [wall], [{ ...hole, kind: 'door' }], 1).niches).toEqual([]);
    expect(readNicheMarks([label], [], [wall], [hole], 1).openings).toEqual([hole]);
    expect(readNicheMarks([{ ...label, y: -500 }], recess, [wall], [hole], 1).niches).toEqual([]);
    g.__NO_NICHE_MARKS = true;
    expect(readNicheMarks([label], recess, [wall], [hole], 1)).toMatchObject({ niches: [], openings: [hole] });
  });
  it('扉の付くニッチを戸と読んだ所は、壁に戻して要確認。閉じた四角の無い隣の通り抜けは残す', () => {
    const box = [s(1000, 940, 1600, 940), s(1000, 1046, 1600, 1046)];
    const niche: Opening = { ...hole, id: 'd', kind: 'door', t0: 940, t1: 1560 };
    const pass: Opening = { ...hole, id: 'p', t0: 1800, t1: 2600 };
    const lb = { ...label, str: 'ニッチ+扉', x: 1300, y: 760 };
    const r = readNicheMarks([lb], box, [wall], [niche, pass], 1);
    expect(r.openings).toEqual([pass]);
    expect(r.notes).toMatchObject([{ kind: 'nicheFilled', state: 'ask' }]);
    // 四角が無い・破線（下がり壁）・外壁・扉と書いていない・注記が開口の前に無いときは残す
    expect(readNicheMarks([lb], [], [wall], [niche], 1).openings).toEqual([niche]);
    expect(readNicheMarks([lb], box.map((q) => ({ ...q, dashed: true })), [wall], [niche], 1).openings).toEqual([niche]);
    expect(readNicheMarks([lb], box, [{ ...wall, exterior: true }], [niche], 1).openings).toEqual([niche]);
    expect(readNicheMarks([{ ...lb, str: 'ニッチ' }], box, [wall], [niche], 1).openings).toEqual([niche]);
    expect(readNicheMarks([{ ...lb, str: 'フカシ壁+ニッチ' }], box, [wall], [{ ...niche, kind: 'open' }], 1).openings).toHaveLength(1);
    expect(readNicheMarks([{ ...lb, x: 2200 }], box, [wall], [niche, pass], 1).openings).toEqual([niche, pass]);
  });
  it('3D: 壁を裏まで抜かない（奥に壁の残りの厚みが立つ）', () => {
    const { niches } = readNicheMarks([label], recess, [wall], [], 1);
    const cuts = nichesOn({ niches } as unknown as Floor, wall, []);
    expect(cuts[0].op).toMatchObject({ t0: 1000, t1: 2200, sill: NICHE_SILL, height: NICHE_HEIGHT });
    const boxes: { base: THREE.Vector3; depth: number }[] = [];
    buildNiche({ box: (_k: unknown, base: THREE.Vector3, _d: unknown, _l: number, _h: number, depth: number) => boxes.push({ base, depth }) } as never, wall, cuts[0], 0, { top: 2.4, kPlus: 'a', kMinus: 'b' });
    expect(boxes[0].depth).toBeCloseTo(0.026, 3);
    // 奥の板の外の面は、壁の裏の面（y = 1065）にそろう
    expect(boxes[0].base.z + boxes[0].depth / 2).toBeCloseTo(1.065, 3);
    expect(nichesOn({ niches } as unknown as Floor, wall, [{ ...hole, kind: 'window' }])).toEqual([]);
  });
});
