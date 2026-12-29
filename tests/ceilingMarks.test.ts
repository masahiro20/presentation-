import { describe, expect, it, afterEach } from 'vitest';
import * as THREE from 'three';
import { parseRecessMark, readCeilingMarks, RECESS_DEPTH } from '../src/parser/ceilingMarks';
import { ceilingsFromFloor, floorCeilingOf } from '../src/parser/ceilingLevels';
import { parseLevelMark, readFloorHeightNotes } from '../src/parser/heightNotes';
import { recessesIn, buildCeilingRecess } from '../src/scene/ceilingRecess3d';
import { MeshBuilder } from '../src/scene/meshBuilder';
import type { Floor, Room, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
const seg = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 } });
const dash = (o: 'h' | 'v', c: number, lo: number, hi: number) => {
  const out = [];
  for (let u = lo; u + 50 <= hi; u += 90) out.push(o === 'h' ? seg(u, c, u + 50, c) : seg(c, u, c, u + 50));
  return out;
};
const text = (str: string, x: number, y: number) => ({ str, x, y, size: 125, angle: 0 });
const box = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, over: Partial<Room> = {}): Room => ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, ...over }) as Room;
const wall = (id: string, x0: number, y0: number, x1: number, y1: number): Wall => ({ id, a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, thickness: 160, exterior: true }) as Wall;
const ldk = box('a', 'LDK', 'ldk', 0, 0, 6000, 4000);
const walls = [wall('n', 0, 0, 6000, 0), wall('w', 0, 0, 0, 4000), wall('s', 0, 4000, 6000, 4000), wall('e', 6000, 0, 6000, 4000)];

describe('天井の凹みの注記と破線', () => {
  afterEach(() => { for (const k of ['CEILING_MARKS', 'CH_OWN_FLOOR', 'FLOOR_CH', 'FL_BRACKET']) delete g[`__NO_${k}`]; });

  it('文字', () => {
    expect(parseRecessMark('ｶｰﾃﾝBOX +間接照明')).toEqual({ kind: 'curtain', light: true });
    expect(parseRecessMark('折上げ天井')).toEqual({ kind: 'raised', light: false });
    expect(parseRecessMark('勾配天井')).toBeNull();
    expect(parseRecessMark('折下げ天井')).toBeNull();
  });

  it('カーテンBOX: 壁の面から破線までの帯。角で折れて続く', () => {
    const segs = [...dash('h', 200, 200, 5900), ...dash('v', 200, 200, 3900)];
    const r = readCeilingMarks([text('カーテンBOX', 3000, 380)], segs, [ldk], walls, 1).recesses;
    expect(r.length).toBe(2);
    expect(r[0]).toMatchObject({ minY: 80, maxY: 200, depth: RECESS_DEPTH });
    expect(r[0].maxX - r[0].minX).toBeGreaterThan(5700);
    expect(r[1]).toMatchObject({ minX: 80, maxX: 200 });
    expect(r[0].light).toBeUndefined();
  });

  it('文字だけ・破線だけ・実線では読まない。スイッチで元のまま', () => {
    expect(readCeilingMarks([text('カーテンBOX', 3000, 380)], [], [ldk], walls, 1).recesses).toEqual([]);
    expect(readCeilingMarks([], dash('h', 200, 200, 5900), [ldk], walls, 1).recesses).toEqual([]);
    expect(readCeilingMarks([text('カーテンBOX', 3000, 380)], [seg(200, 200, 5900, 200)], [ldk], walls, 1).recesses).toEqual([]);
    g.__NO_CEILING_MARKS = true;
    expect(readCeilingMarks([text('カーテンBOX', 3000, 380)], dash('h', 200, 200, 5900), [ldk], walls, 1).recesses).toEqual([]);
  });

  it('3D: 凹みの上の面が、天井より depth 高い所にできる。間接照明の注記があるときだけ光の線', () => {
    const f = { rooms: [ldk], ceilingRecesses: [{ id: 'c', minX: 80, minY: 80, maxX: 5920, maxY: 200, depth: 150 }] } as unknown as Floor;
    const [c] = recessesIn(f, ldk, []);
    expect(recessesIn(f, ldk, [{ minX: 0, minY: 0, maxX: 6000, maxY: 1000 }])).toEqual([]);
    const top = (light: boolean) => {
      const mb = new MeshBuilder();
      buildCeilingRecess(mb, 'int.ceiling', { ...c, light }, 2.5, 0.4, [c]);
      const o = mb.build(() => new THREE.MeshBasicMaterial());
      const keys = new Set<string>();
      o.traverse((q) => { if ((q as THREE.Mesh).isMesh) keys.add(String(q.userData.matKey)); });
      return { y: new THREE.Box3().setFromObject(o).max.y, keys };
    };
    expect(top(false).y).toBeCloseTo(2.65, 2);
    expect(top(false).keys.has('f.cove')).toBe(false);
    expect(top(true).keys.has('f.cove')).toBe(true);
  });
});

describe('CH は、その部屋の床からの高さ', () => {
  afterEach(() => { for (const k of ['CH_OWN_FLOOR', 'FLOOR_CH', 'FL_BRACKET']) delete g[`__NO_${k}`]; });
  const rooms = () => [box('a', 'LDK', 'ldk', 0, 0, 6000, 4000), box('b', '玄関', 'entrance', 6000, 0, 8000, 2000), box('c', '畳コーナー', 'japanese', 0, 4000, 2000, 6000), box('d', '物入', 'storage', 6000, 2000, 7000, 3000)];
  const read = (rs: Room[], ts: [string, number, number][]) => {
    const n = readFloorHeightNotes({ rooms: rs, walls: [], openings: [], stairs: [] }, ts.map(([s, x, y]) => text(s, x, y)));
    ceilingsFromFloor(rs, n);
    return rs;
  };

  it('かっこで囲んだ床の高さ', () => {
    expect(parseLevelMark('<FL-150>')).toMatchObject({ value: -150, strength: 'fl' });
    expect(parseLevelMark('(FL+406.6)')).toMatchObject({ value: 407 });
    expect(parseLevelMark('< FL± 0 >')).toMatchObject({ value: 0 });
    g.__NO_FL_BRACKET = true;
    expect(parseLevelMark('<FL-150>')).toBeNull();
  });

  it('玄関 CH2650（FL-150）と小上がり CH2093.4（FL+406.6）は、LDK の CH2500 と同じ高さ', () => {
    const rs = read(rooms(), [['CH=2500', 3000, 2000], ['CH=2650', 7000, 1000], ['<FL-150>', 7000, 1200], ['(CH 2,093.4)', 1000, 5000], ['(FL+406.6)', 1000, 5200]]);
    expect(rs.map((r) => r.ceilingHeight)).toEqual([2500, 2500, 2500, undefined]);
    expect(rs[1].floorOffset).toBe(-150);
    expect(floorCeilingOf(rs, 2400)).toBe(2500);
  });

  it('玄関の床の高さが無くても、まわりより 100〜250 高い CH はまわりにそろえる。同じ値なら触らない', () => {
    expect(read(rooms(), [['CH=2500', 3000, 2000], ['CH=2680', 7000, 1000]])[1].ceilingHeight).toBe(2500);
    expect(read(rooms(), [['CH=2500', 3000, 2000], ['CH=2500', 7000, 1000]])[1].ceilingHeight).toBe(2500);
    expect(read(rooms(), [['CH=2500', 3000, 2000], ['CH=4200', 7000, 1000]])[1].ceilingHeight).toBe(4200);
  });

  it('1 室の中に ±0 と +330 があれば、部屋ぜんたいは上げない', () => {
    const rs = read(rooms(), [['CH=2500', 3000, 2000], ['<FL±0>', 3000, 2200], ['<FL+330>', 5000, 1000]]);
    expect(rs[0].floorOffset).toBeUndefined();
    // 名前が段差を言っている部屋（ダウンフロア）は、±0 の印がまぎれていても、書いてある段差
    const down = read([box('a', 'ダウンフロア', 'living', 0, 0, 6000, 4000)], [['FL±0', 200, 2000], ['<FL-260>', 3000, 2200]]);
    expect(down[0].floorOffset).toBe(-260);
  });

  it('かっこの床の高さがあっても、段の脇の「+150」だけの印は、部屋の床の高さにしない', () => {
    const rs = read(rooms(), [['<FL-150>', 7000, 1200], ['+150', 5800, 1000]]);
    expect(rs[1].floorOffset).toBe(-150);
    expect(rs[0].floorOffset).toBeUndefined();
  });

  it('CH の書いてある部屋が少ない階は、標準の 2400 のまま', () => {
    const rs = read(rooms(), [['CH=2200', 6500, 2500]]);
    expect(floorCeilingOf(rs, 2400)).toBe(2400);
    g.__NO_FLOOR_CH = true;
    expect(floorCeilingOf(read(rooms(), [['CH=2500', 3000, 2000]]), 2400)).toBe(2400);
  });
});
