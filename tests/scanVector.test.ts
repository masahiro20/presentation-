// 画像の図面から線・曲線・塗り・文字を起こす（scanVector.ts・scanText.ts）と、起こした線の設備・ポーチの読み。図形は全部ここで描いた合成の物
import { afterEach, describe, expect, it } from 'vitest';
import { closedSide, dashedBars, looseBands, ontoFace, rejoin, SCAN_BLOCK, SCAN_FILL, tidyBands, tileAreas, tileLines, vectorizeScan } from '../src/parser/scanVector';
import { findTextLines, planWord } from '../src/parser/scanText';
import { guessWetRoom } from '../src/parser/fixtureScore';
import { onlyScans, tilePorches, tracedReadable } from '../src/parser/index';
import type { PageVectors } from '../src/parser/pdfExtract';
import type { BuildingModel, Room } from '../src/core/types';

const MM = 300 / 25.4;
const SCALE = 300 / 72;
type Bar = Parameters<typeof tidyBands>[0][number];
const bar = (hor: boolean, o: number, t0: number, t1: number, d: number): Bar => ({ hor, o, t0, t1, d });
const G = globalThis as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(G)) if (k.startsWith('__NO_SCAN')) delete G[k];
});

/** 白い紙に描く（単位は紙の mm） */
function paper(wmm: number, hmm: number) {
  const w = Math.round(wmm * MM);
  const h = Math.round(hmm * MM);
  const g = new Uint8Array(w * h).fill(255);
  const rect = (x0: number, y0: number, x1: number, y1: number, v = 60) => {
    for (let y = Math.round(y0 * MM); y < Math.round(y1 * MM); y++) for (let x = Math.round(x0 * MM); x < Math.round(x1 * MM); x++) if (x >= 0 && y >= 0 && x < w && y < h) g[y * w + x] = v;
  };
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, v = 60) => {
    for (let t = a0; t <= a1; t += 0.3 / (r * MM)) for (const k of [-0.05, 0, 0.05]) g[Math.round((cy + Math.sin(t) * (r + k)) * MM) * w + Math.round((cx + Math.cos(t) * (r + k)) * MM)] = v;
  };
  return { g, w, h, rect, arc };
}
const fillBox = (f: { polygon: { x: number; y: number }[] }) => {
  const xs = f.polygon.map((p) => (p.x * 25.4) / 72);
  const ys = f.polygon.map((p) => (p.y * 25.4) / 72);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

describe('画像から線を起こす', () => {
  it('壁の帯は塗り、細い線は線になる', () => {
    const p = paper(80, 60);
    p.rect(10, 10, 60, 11.6);
    p.rect(10, 10, 11.6, 50);
    p.rect(20, 30, 50, 30.2);
    const v = vectorizeScan(p.g, p.w, p.h, SCALE);
    const walls = v.fills.filter((f) => f.color === SCAN_FILL).map(fillBox);
    expect(walls.some((b) => b[2] - b[0] > 45 && Math.abs(b[3] - b[1] - 1.6) < 0.2)).toBe(true);
    expect(walls.some((b) => b[3] - b[1] > 35 && Math.abs(b[2] - b[0] - 1.6) < 0.2)).toBe(true);
    const thin = v.segments.filter((s) => s.source === 'stroke');
    expect(thin.length).toBe(1);
    expect((Math.abs(thin[0].a.x - thin[0].b.x) * 25.4) / 72).toBeCloseTo(30, 0);
  });

  it('壁より厚い塊（黒い台所・食卓）は、壁と違う色の塗りになる', () => {
    const p = paper(80, 60);
    p.rect(5, 5, 75, 6.6);
    p.rect(30, 20, 55, 30, 40);
    const v = vectorizeScan(p.g, p.w, p.h, SCALE);
    const block = v.fills.filter((f) => f.color === SCAN_BLOCK).map(fillBox);
    expect(block.length).toBe(1);
    expect(block[0][2] - block[0][0]).toBeCloseTo(25, 0);
    expect(v.segments.some((s) => s.source === 'fill' && s.color === SCAN_BLOCK)).toBe(false);
  });

  /** 縦の壁の切れ目（y=20〜29）に、下を吊元にして左へ開く戸。閉じた側にも枠の線がある */
  const door = () => {
    const p = paper(60, 60);
    p.rect(30, 5, 31.6, 20);
    p.rect(30, 29, 31.6, 50);
    p.rect(30, 20, 30.15, 29);
    p.rect(31.45, 20, 31.6, 29);
    p.rect(21.8, 28.6, 30.6, 28.75);
    p.arc(30.8, 28.7, 9, Math.PI, 1.5 * Math.PI);
    return vectorizeScan(p.g, p.w, p.h, SCALE);
  };
  const inGap = (v: ReturnType<typeof vectorizeScan>) =>
    v.segments.filter((s) => s.source === 'stroke' && Math.abs(s.a.x - s.b.x) < 0.5 && Math.abs(s.a.y - s.b.y) > 12 && (s.a.x * 25.4) / 72 > 29 && (Math.min(s.a.y, s.b.y) * 25.4) / 72 > 18).length;
  it('戸の弧は 90°ちょうどの 1 本になり、閉じた側の枠の線は残さない', () => {
    const v = door();
    expect(v.curves.length).toBe(1);
    const c = v.curves[0];
    expect((Math.hypot(c.p0.x - c.p3.x, c.p0.y - c.p3.y) * 25.4) / 72).toBeCloseTo(9 * Math.SQRT2, 0);
    expect(inGap(v)).toBe(0);
    G.__NO_SCAN_DOOR_SIDE = true;
    expect(inGap(door())).toBeGreaterThan(0);
  });

  it('文字として読めた所は線にしない', () => {
    const p = paper(60, 40);
    p.rect(10, 10, 20, 10.3);
    p.rect(30, 10, 45, 10.3);
    const e = { x0: 9 * MM, y0: 9 * MM, x1: 21 * MM, y1: 11 * MM };
    expect(vectorizeScan(p.g, p.w, p.h, SCALE).segments.length).toBe(2);
    expect(vectorizeScan(p.g, p.w, p.h, SCALE, [e]).segments.length).toBe(1);
  });
});

describe('壁の帯をそろえる', () => {
  it('長さの向きに裂けた帯は、1 枚にまとまる', () => {
    const r = tidyBands([bar(true, 100, 0, 600, 9), bar(true, 111, 0, 600, 9)], MM);
    expect(r.length).toBe(1);
    expect(r[0].d).toBeGreaterThan(16);
  });

  /** 縦の壁に突き当たる、半分の厚みの横の壁。となりに戸袋の点線（inked） */
  const half = () => tidyBands([bar(true, 300, 0, 900, 20), bar(false, 10, 0, 900, 20), bar(true, 605, 20, 200, 10)], MM, (hor, o) => (hor && o > 612 && o < 622 ? 0.6 : 0));
  it('戸袋だけでできた半分の壁は、戸の線のある側へふつうの厚みに広げる', () => {
    const b = half().find((q) => q.hor && q.o > 500)!;
    expect(b.d).toBe(20);
    expect(b.o - b.d / 2).toBeCloseTo(600, 0);
    G.__NO_SCAN_HALF_WALL = true;
    expect(half().find((q) => q.hor && q.o > 500)!.d).toBeLessThan(14);
  });

  it('家の壁から離れた小さな帯の集まりは家具、壁の並びの中の方立は壁', () => {
    const walls = [bar(true, 10, 0, 600, 20), bar(false, 10, 0, 600, 20)];
    const chair = [bar(true, 300, 300, 350, 10), bar(false, 300, 300, 350, 10)];
    const post = bar(true, 10, 700, 730, 20);
    const l = looseBands([...walls, ...chair, post], MM);
    expect([...l].sort()).toEqual([...chair].sort());
    expect(l.has(post)).toBe(false);
  });
});

describe('細い線の片付け', () => {
  it('方眼の線で切れた線は 1 本に戻る（離れた線・ずれた線はつながない）', () => {
    const ls = [bar(true, 50, 0, 100, 2), bar(true, 50.4, 102, 200, 2), bar(true, 50, 230, 300, 2), bar(true, 60, 201, 300, 2)];
    rejoin(ls, 0.35 * MM);
    expect(ls.map((b) => [b.t0, b.t1])).toEqual([[0, 200], [201, 300], [230, 300]]);
  });

  it('壁の切れ目の枠の線は、壁の面にそろう（遠い線・壁の外の線はそのまま）', () => {
    const w = [bar(true, 100, 0, 200, 20)];
    expect(ontoFace(bar(true, 112, 205, 300, 2), w, MM)).toBe(110);
    expect(ontoFace(bar(true, 120, 205, 300, 2), w, MM)).toBe(120);
    expect(ontoFace(bar(true, 112, 400, 500, 2), w, MM)).toBe(112);
    G.__NO_SCAN_FACE = true;
    expect(ontoFace(bar(true, 112, 205, 300, 2), w, MM)).toBe(112);
  });

  it('等しい間隔の切れ端は破線', () => {
    const d = [0, 1, 2, 3, 4].map((i) => bar(true, 10, i * 30, i * 30 + 20, 2));
    const solid = bar(true, 90, 0, 300, 2);
    const s = dashedBars([...d, solid], MM);
    expect(s.size).toBe(5);
    expect(s.has(solid)).toBe(false);
  });

  it('縦横に並ぶ目地はタイル、階段の段の線は残す', () => {
    const p = 2 * MM;
    const grid = [0, 1, 2, 3, 4, 5].flatMap((i) => [bar(true, i * p, 0, 5 * p, 2), bar(false, i * p, 0, 5 * p, 2)]);
    const stairs = [...[0, 1, 2, 3, 4, 5, 6].map((i) => bar(false, 1000 + i * p, 0, 120, 2)), bar(true, 0, 1000, 1000 + 6 * p, 2), bar(true, 120, 1000, 1000 + 6 * p, 2)];
    const t = tileLines([...grid, ...stairs], MM);
    expect(t.size).toBe(grid.length);
    expect(tileAreas(t, MM).length).toBe(1);
  });
});

describe('戸の閉じた側', () => {
  const c = { c: { x: 100, y: 200 }, r: 100 };
  it('吊元と弧の端の両方の先に壁がある側', () => {
    const s = closedSide(c, Math.PI, Math.PI / 2, [bar(false, 100, 0, 98, 20), bar(false, 100, 203, 400, 20)], MM);
    expect(s).toMatchObject({ hor: false, t0: 100, t1: 200 });
    expect(s!.tip.x).toBeCloseTo(0, 5);
  });
  it('どちらとも言えなければ決めない', () => {
    expect(closedSide(c, Math.PI, Math.PI / 2, [], MM)).toBeNull();
  });
});

describe('画像の文字', () => {
  it('図面の言葉だけを受け取る', () => {
    expect(planWord('1.820', 80)?.str).toBe('1,820');
    expect(planWord('(5 3 帖 )', 90)?.str).toBe('5.3帖');
    expect(planWord('ホー ル', 90)).toEqual({ str: 'ホール' });
    expect(planWord('し LDK', 77)?.str).toBe('LDK');
    expect(planWord('くう', 90)).toBeNull();
    expect(planWord('LB', 90)).toBeNull();
  });
  it('字を直して読んだ物には印が付く', () => {
    expect(planWord('主 究 室', 44)).toEqual({ str: '主寝室', fixed: true });
    expect(planWord('トレ', 59)).toEqual({ str: 'トイレ', fixed: true });
    expect(planWord('トレ', 20)).toBeNull();
  });

  it('字の高さのそろった並びを 1 行に。設備の線が重なった行は、字の並びの上下も返す', () => {
    const p = paper(60, 40);
    for (let i = 0; i < 5; i++) p.rect(10 + i * 2.2, 10, 11.6 + i * 2.2, 11.8);
    p.rect(30.2, 7, 30.5, 11.3);
    for (let i = 0; i < 4; i++) p.rect(31 + i * 2.2, 10, 32.6 + i * 2.2, 11.8);
    const { lines } = findTextLines(p.g, p.w, p.h, SCALE);
    expect(lines.length).toBe(2);
    const [a, b] = lines.sort((x, y) => x.x0 - y.x0);
    expect(a.row).toBeUndefined();
    expect((b.y1 - b.y0) / MM).toBeGreaterThan(4);
    expect((b.row![1] - b.row![0]) / MM).toBeLessThan(2.4);
  });
});

describe('名前の読めない部屋', () => {
  const room = (w: number, h: number): Room => ({ id: 'r', name: '室', type: 'other', polygon: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], area: (w * h) / 1e6, labelPos: { x: w / 2, y: h / 2 } }) as Room;
  const seg = (x0: number, y0: number, x1: number, y1: number) => ({ a: { x: x0, y: y0 }, b: { x: x1, y: y1 }, source: 'stroke' });
  /** 両端が半円の輪郭。わざと継ぎ目を 25mm ずつあける */
  const tub = (x: number, y: number, L: number, S: number) => {
    const out = [seg(x + S / 2 + 25, y, x + L - S / 2 - 25, y), seg(x + S / 2 + 25, y + S, x + L - S / 2 - 25, y + S)];
    for (const [cx, a0] of [[x + S / 2, Math.PI / 2], [x + L - S / 2, -Math.PI / 2]])
      for (let i = 0; i < 12; i++) {
        const [p, q] = [i, i + 1].map((k) => a0 + (Math.PI * k) / 12);
        out.push(seg(cx + (Math.cos(p) * S) / 2, y + S / 2 + (Math.sin(p) * S) / 2, cx + (Math.cos(q) * S) / 2, y + S / 2 + (Math.sin(q) * S) / 2));
      }
    return out;
  };
  it('輪郭の切れた浴槽から浴室。空の部屋は決めない', () => {
    expect(guessWetRoom(room(1820, 1820), tub(170, 150, 1450, 660), [])).toBe('bath');
    expect(guessWetRoom(room(1820, 1820), [], [])).toBeNull();
    expect(guessWetRoom(room(1820, 1820), [seg(300, 300, 900, 300), seg(900, 300, 900, 900), seg(900, 900, 300, 900), seg(300, 900, 300, 300)], [])).toBeNull();
  });

  it('玄関のとなりのタイルだけをポーチにする', () => {
    const t = { x0: 0, y0: 0, x1: 40, y1: 40 };
    const text = (str: string, cx: number, cy: number) => ({ str, cx, cy, size: 5, width: 10, angle: 0 });
    expect(tilePorches([t], [text('玄関', 70, 20)])[0]).toMatchObject({ str: 'ポーチ', cx: 20, cy: 20 });
    expect(tilePorches([t], [text('玄関', 300, 20)])).toEqual([]);
    expect(tilePorches([t], [text('玄関', 20, 20)])).toEqual([]);
  });

  it('部屋にならない切れ端だけの読みは、家として出さない', () => {
    expect(tracedReadable({ floors: [] } as unknown as BuildingModel)).toBe(false);
    const f = { level: 1, rooms: [room(3000, 3000)], walls: [], openings: [], stairs: [], outline: [] };
    expect(tracedReadable({ floors: [f] } as unknown as BuildingModel)).toBe(false);
  });

  it('CAD の線のページがある図面では、混じった画像のページを起こさない', () => {
    const pg = (n: number, raster: boolean) => ({ segments: Array(n).fill(0), ...(raster ? { raster: {} } : {}) }) as unknown as PageVectors;
    expect(onlyScans([pg(0, true)])).toBe(true);
    expect(onlyScans([pg(20, false), pg(0, true)])).toBe(true);
    expect(onlyScans([pg(3000, false), pg(0, true)])).toBe(false);
    expect(onlyScans([pg(20, false)])).toBe(false);
  });
});
