// 読み取り精度の 5 巡目（チケット 46）: 設備の取り違え・読み落とし。形はすべて作り物（お客様の図面は使わない）
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { readBasins, readDetailToilets, readWasherWords, type BasinCand } from '../src/parser/basinSymbols';
import { readUKitchens } from '../src/parser/uKitchens';
import { readXBoxes } from '../src/parser/xBoxes';
import type { LineSeg } from '../src/parser/lineSofas';
import { alignByTiltedStairs, readTiltedStairs } from '../src/parser/tiltedStairs';
import { stairSideRails } from '../src/parser/stairBands';
import { ensureOpenings } from '../src/parser/ensureOpenings';
import { detectWalls } from '../src/parser/walls';
import { freeSwingDoors, panelRunSliding } from '../src/parser/doorWidths';
import { domaBeforeStairs, joinSplitHalls, studyWithChairs } from '../src/parser/roomJoins';
import { floorGrid, gridOfLoops, maskComponents, upperWedges } from '../src/core/roofGrid';
import { insideLoops } from '../src/core/geometry';
import { buildRoofs } from '../src/scene/roof';
import { addedRoofArea, takeoff } from '../src/estimate/areas';
import { stairQuad, tiltPoint } from '../src/core/stairs';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, FurnitureItem, Opening, Room, Stair, Wall } from '../src/core/types';

const g = globalThis as Record<string, unknown>;
const set = new Set<string>();
const no = (k: string) => {
  g[`__NO_${k}`] = true;
  set.add(`__NO_${k}`);
};
afterEach(() => {
  for (const k of set) delete g[k];
  set.clear();
});
const seg = (ax: number, ay: number, bx: number, by: number): LineSeg => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
const box = (x0: number, y0: number, x1: number, y1: number): LineSeg[] => [seg(x0, y0, x1, y0), seg(x1, y0, x1, y1), seg(x1, y1, x0, y1), seg(x0, y1, x0, y0)];
const poly = (pts: [number, number][], close = true): LineSeg[] => pts.slice(close ? 0 : 1).map((p, i) => (close ? seg(...p, ...pts[(i + 1) % pts.length]) : seg(...pts[i], ...p)));
const ring = (cx: number, cy: number, rx: number, ry: number, n = 24) => poly(Array.from({ length: n }, (_, i): [number, number] => [cx + rx * Math.cos((i * 2 * Math.PI) / n), cy + ry * Math.sin((i * 2 * Math.PI) / n)]));
const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const cand = (x0: number, y0: number, x1: number, y1: number, roomId: string, kind?: string): BasinCand => ({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, roomId, kind });
const band0 = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const inwardOf = (it: FurnitureItem) => ({ x: Math.round(-Math.sin((it.rot * Math.PI) / 180) * 100) / 100, y: Math.round(Math.cos((it.rot * Math.PI) / 180) * 100) / 100 });

describe('流し・手洗いの記号', () => {
  const hall = room('h', 'ホール', 'hall', 0, 0, 1820, 3640);
  // 左の壁沿いの台 650×1,750 の中に、四角いボウル 300×780。水栓の細い四角が、壁の側の縁をまたぐ
  const bowl = [...box(60, 500, 710, 2250), ...box(300, 900, 600, 1680), ...box(215, 1275, 390, 1306)];
  const top = cand(60, 500, 710, 2250, 'h');
  it('四角いボウル ＋ 縁をまたぐ水栓 → 手洗い（台の長さ・ボウルの位置・水栓の側が壁）', () => {
    const [it] = readBasins(bowl, [hall], [top], [], [], [], 1).items;
    expect([it.kind, it.x, it.y, it.w, it.washStyle]).toEqual(['washstand', 60, 1375, 1.75, 'custom']);
    expect(inwardOf(it).x).toBe(1);
    // ボウルは台の中心から 85mm（並びの向きは rot 270 = 図面の上）
    expect(it.bowls![0]).toBeCloseTo(0.085, 1);
    no('FAUCET_BOWL');
    expect(readBasins(bowl, [hall], [top], [], [], [], 1).items).toHaveLength(0);
  });
  it('水栓の無い四角・台所の流し・もう洗面台のある所では置かない', () => {
    expect(readBasins(bowl.slice(0, 8), [hall], [top], [], [], [], 1).items).toHaveLength(0);
    expect(readBasins(bowl, [{ ...hall, type: 'ldk' }], [top], [], [], [], 1).items).toHaveLength(0);
    const have: FurnitureItem = { id: 'pw1_1', kind: 'washstand', x: 60, y: 1375, rot: 270, w: 1.75, roomId: 'h' };
    expect(readBasins(bowl, [hall], [top], [], [], [have], 1).items).toEqual([have]);
  });
  it('二重の四角（1 辺だけ重なる）→ 流し。×印のあるもの・真ん中に入れ子のものは読まない', () => {
    const w = room('w', '脱衣ランドリー', 'washroom', 0, 0, 2730, 1820);
    const segs = [...box(60, 600, 645, 1170), ...box(190, 660, 645, 1090)];
    const cs = [cand(60, 600, 645, 1170, 'w', 'washer'), cand(190, 660, 645, 1090, 'w')];
    const [it] = readBasins(segs, [w], cs, [], [], [], 1).items;
    expect([it.kind, it.x, it.y]).toEqual(['washstand', 60, 885]);
    expect(inwardOf(it).x).toBe(1);
    expect(readBasins([...segs, seg(60, 600, 645, 1170)], [w], cs, [], [], [], 1).items).toHaveLength(0);
    expect(readBasins(segs, [w], [cs[0], cand(130, 660, 575, 1090, 'w')], [], [], [], 1).items).toHaveLength(0);
    no('SLOP_SINK');
    expect(readBasins(segs, [w], cs, [], [], [], 1).items).toHaveLength(0);
  });
  it('角の丸い槽 ＋ 後ろの真ん中の水栓 → 流し。水栓の無い槽（椅子の座面）は読まない', () => {
    const r = room('g', '車庫', 'garage', 0, 0, 6000, 6000);
    const corner = (cx: number, cy: number, a0: number) => poly(Array.from({ length: 6 }, (_, i): [number, number] => [cx + 50 * Math.cos(((a0 + i * 18) * Math.PI) / 180), cy + 50 * Math.sin(((a0 + i * 18) * Math.PI) / 180)]), false);
    const tub = [seg(1000, 200, 1000, 500), seg(1400, 200, 1400, 500), ...corner(1050, 500, 90), ...corner(1350, 500, 0), seg(1050, 550, 1350, 550)];
    const tap = ring(1200, 230, 25, 40, 12);
    const [it] = readBasins([...tub, ...tap], [r], [], [], [], [], 1).items;
    expect(it.kind).toBe('washstand');
    expect(inwardOf(it).y).toBe(1);
    expect(it.y).toBe(60);
    expect(readBasins(tub, [r], [], [], [], [], 1).items).toHaveLength(0);
    no('ROUND_BASIN');
    expect(readBasins([...tub, ...tap], [r], [], [], [], [], 1).items).toHaveLength(0);
  });
  it('斜めの台の中のボウル → 斜めに置いた造作の洗面台', () => {
    const t = (15 * Math.PI) / 180;
    const p = (u: number, v: number): [number, number] => [1000 + u * Math.cos(t) - v * Math.sin(t), 1000 + u * Math.sin(t) + v * Math.cos(t)];
    const pts = [p(-100, -100), p(3000, -100), p(3000, 2000), p(-100, 2000)];
    const r = { ...hall, polygon: pts.map(([x, y]) => ({ x, y })) };
    const segs = poly([p(400, 0), p(2200, 0), p(2200, 600), p(400, 600)]);
    const [bx, by] = p(900, 300);
    const [it] = readBasins(segs, [r], [], [{ x: bx, y: by }], [], [], 1).items;
    expect([it.kind, it.w, it.rot]).toEqual(['washstand', 1.8, 15]);
    expect(readBasins(segs, [r], [], [], [], [], 1).items).toHaveLength(0);
    no('TILT_BASIN');
    expect(readBasins(segs, [r], [], [{ x: bx, y: by }], [], [], 1).items).toHaveLength(0);
  });
});

describe('設備の取り違え', () => {
  const hall = room('h', 'ホール', 'hall', 0, 0, 1820, 3640);
  const wash: FurnitureItem = { id: 'pc1_1', kind: 'washstand', x: 60, y: 1000, rot: 270, w: 1, roomId: 'h' };
  const c = cand(60, 500, 560, 1500, 'h', 'washstand');
  it('ホールの手洗い: 台の外形とボウルがあれば残し、雲形の絵・ボウルの無い棚は外す', () => {
    const cloud = ring(310, 1000, 240, 490, 40);
    const shelf = [...box(60, 500, 560, 1500), ...box(60, 700, 200, 1300)];
    const sink = [...box(60, 500, 560, 1500), ...ring(310, 1000, 160, 220)];
    const run = (s: LineSeg[]) => readBasins(s, [hall], [c], [], [], [wash], 1).items;
    expect(run(cloud)).toHaveLength(0);
    expect(run(shelf)).toHaveLength(0);
    expect(run(sink)).toEqual([wash]);
    no('BASIN_CHECK');
    expect(run(cloud)).toEqual([wash]);
  });
  it('椅子の背の形と同じ所の洗濯機は外す', () => {
    const w: FurnitureItem = { id: 'pc1_2', kind: 'washer', x: 60, y: 800, rot: 270, roomId: 'h' };
    const cs = [cand(60, 500, 600, 1100, 'h', 'washer')];
    expect(readBasins([], [hall], cs, [], [{ x: 330, y: 800 }], [w], 1).items).toHaveLength(0);
    expect(readBasins([], [hall], cs, [], [], [w], 1).items).toEqual([w]);
    no('CHAIR_NOT_WASHER');
    expect(readBasins([], [hall], cs, [], [{ x: 330, y: 800 }], [w], 1).items).toEqual([w]);
  });
  it('「洗濯機」と書いた 2 つ目の枠にも洗濯機を置く', () => {
    const w: FurnitureItem = { id: 'pc1_2', kind: 'washer', x: 60, y: 300, rot: 270, roomId: 'h' };
    const cs = [cand(60, 0, 680, 620, 'h', 'washer'), cand(60, 740, 680, 1360, 'h', 'washer')];
    const texts = [{ str: '洗濯機', x: 300, y: 1000 }];
    const r = readWasherWords(cs, texts, [w], 1).items;
    expect(r.map((i) => [i.kind, i.x, i.y, i.rot])).toEqual([['washer', 60, 300, 270], ['washer', 60, 1050, 270]]);
    expect(readWasherWords(cs, [], [w], 1).items).toEqual([w]);
    no('WASHER_WORDS');
    expect(readWasherWords(cs, texts, [w], 1).items).toEqual([w]);
  });
  it('「給湯器」と書いた×印の枠は洗濯機にしない。「AC」（上の壁のエアコン）は見ない', () => {
    const w = room('w', 'ランドリー', 'washroom', 0, 0, 2730, 1820);
    const x = [{ cx: 500, cy: 460, w: 800, h: 800 }];
    const segs = [...box(100, 60, 900, 860), seg(100, 60, 900, 860), seg(900, 60, 100, 860)];
    const run = (str: string) => readXBoxes(x, [], segs, [w], [], 1, [{ str, x: 500, y: 460 }]).items.map((i) => i.kind);
    expect(run('給湯器')).toEqual([]);
    expect(run('AC')).toEqual(['washer']);
    no('XBOX_WORDS');
    expect(run('給湯器')).toEqual(['washer']);
  });
  it('便所の壁を背にした、細かい線の長い記号 → 便器', () => {
    const wc = room('wc', 'トイレ', 'toilet', 0, 0, 1820, 910);
    const s = { x: 420, y: 455, w: 700, h: 500 };
    const segs = ring(420, 455, 330, 200, 60);
    const [t] = readDetailToilets([s], segs, [wc], [], 1).items;
    expect([t.kind, t.x, t.y]).toEqual(['toilet', 70, 455]);
    expect(inwardOf(t).x).toBe(1);
    expect(readDetailToilets([{ ...s, x: 900 }], segs, [wc], [], 1).items).toHaveLength(0);
    no('DETAIL_TOILET');
    expect(readDetailToilets([s], segs, [wc], [], 1).items).toHaveLength(0);
  });
});

describe('コの字の造作キッチン', () => {
  // 右の壁（x=4,000）沿いのコンロの台、左に流しの台（910×2,000）、下でつながる奥行 840 の台
  const dk = room('dk', 'ＤＫ', 'dining', 0, -3000, 4000, 4000);
  const outer = poly([[1200, 0], [2100, 0], [2100, 1160], [3290, 1160], [3290, 100], [3940, 100], [3940, 2000], [1200, 2000]]);
  const sink = cand(1590, 200, 2010, 1000, 'dk');
  const burners = [[3500, 500], [3500, 750], [3700, 620]].map(([x, y]) => ({ minX: x - 100, maxX: x + 100, minY: y - 100, maxY: y + 100 }));
  it('Ⅱ型のキッチン ＋ つなぎの台', () => {
    const [k, t] = readUKitchens(outer, [dk], [sink], burners, [], 1).items;
    expect([k.kind, k.kitchenType, k.x, k.y, k.d, k.drawnLen, k.backLen]).toEqual(['kitchen', 'two', 3940, 1000, 2.29, 2, 1.06]);
    expect(inwardOf(k).x).toBe(-1);
    expect([t.variant, t.y, t.w, t.d]).toEqual(['counter', 1160, 1.84, 0.84]);
    expect(inwardOf(t).y).toBe(1);
    no('U_KITCHEN');
    expect(readUKitchens(outer, [dk], [sink], burners, [], 1).items).toHaveLength(0);
  });
  it('コンロの丸が無い・流しが無い・もうキッチンがあれば読まない', () => {
    expect(readUKitchens(outer, [dk], [sink], burners.slice(1), [], 1).items).toHaveLength(0);
    expect(readUKitchens(outer, [dk], [], burners, [], 1).items).toHaveLength(0);
    const have: FurnitureItem = { id: 'pc1_1', kind: 'kitchen', x: 0, y: 0, rot: 0, roomId: 'dk' };
    expect(readUKitchens(outer, [dk], [sink], burners, [have], 1).items).toEqual([have]);
  });
});

describe('斜めに振れた直階段', () => {
  // 10 度振れた、幅 900・段 12 本（間隔 230）の階段室
  const T = 10;
  const r = (T * Math.PI) / 180;
  const rot = (x: number, y: number) => ({ x: 5000 + x * Math.cos(r) - y * Math.sin(r), y: 5000 + x * Math.sin(r) + y * Math.cos(r) });
  const line = (x0: number, y0: number, x1: number, y1: number): LineSeg => ({ a: rot(x0, y0), b: rot(x1, y1) });
  const quad = [rot(-600, -1500), rot(600, -1500), rot(600, 1800), rot(-600, 1800)];
  const stairRoom = { ...room('s', '階段', 'stairs', 0, 0, 1, 1), polygon: quad };
  const treads = Array.from({ length: 12 }, (_, i) => line(-450, -1265 + i * 230, 450, -1265 + i * 230));
  const sides = [line(-450, -1265, -450, 1265), line(450, -1265, 450, 1265)];
  const words = (str: string, end: 1 | -1) => [{ str, ...rot(0, end * 1450) }];
  const read = (str: string, end: 1 | -1, segs = [...treads, ...sides]) => readTiltedStairs(segs, [stairRoom], words(str, end), [], 1).stairs;

  it('段の並び ＋ UP の字 → 傾きを戻した四角と角度で読む', () => {
    const [s] = read('UP', 1);
    expect([s.kind, s.entry, s.goesUp, s.tilt]).toEqual(['straight', 's', true, T]);
    expect(Math.abs(s.maxX - s.minX - 900)).toBeLessThan(5);
    expect(Math.abs(s.maxY - s.minY - 2530)).toBeLessThan(5);
    expect(s.treadPitch).toBeCloseTo(230, 0);
    // 4 隅は、図の階段の隅に戻る
    const q = stairQuad(s)[0];
    const want = rot(-450, -1265);
    expect(Math.hypot(q.x - want.x, q.y - want.y)).toBeLessThan(5);
    no('TILTED_STAIR');
    expect(read('UP', 1)).toHaveLength(0);
  });
  it('UP / DN の字が無い・段が 5 本以下・もう階段のある部屋では読まない', () => {
    expect(readTiltedStairs([...treads, ...sides], [stairRoom], [], [], 1).stairs).toHaveLength(0);
    expect(read('UP', 1, [...treads.slice(0, 5), ...sides])).toHaveLength(0);
    const [s] = read('UP', 1);
    expect(readTiltedStairs([...treads, ...sides], [stairRoom], words('UP', 1), [s], 1).stairs).toHaveLength(0);
  });
  it('地下と 1 階の図に同じ斜めの階段があれば、地下を動かして重ねる（形が違えば動かさない）', () => {
    const [up] = read('UP', 1);
    const [dn] = read('DN', -1);
    const fl = (level: number, s: Stair): Floor => ({ level, elevation: 0, height: 2900, ceilingHeight: 2400, outline: [], rooms: [], openings: [], walls: [], stairs: [s] });
    const moved = (s: Stair) => ({ ...s, minY: s.minY - 910, maxY: s.maxY - 910 });
    const run = (lo: Stair) => alignByTiltedStairs([fl(0, lo), fl(1, { ...dn, goesUp: false })])?.d ?? null;
    expect(run(moved(up))).toEqual({ x: 0, y: 910 });
    expect(run({ ...moved(up), tilt: 16 })).toBeNull();
    no('TILTED_STAIR_ALIGN');
    expect(run(moved(up))).toBeNull();
  });
  it('3D: 踏板が、図の階段の位置に斜めに並ぶ', () => {
    const O4 = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }];
    const fl = (level: number, stairs: Stair[]): Floor => ({
      level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, outline: [O4], openings: [], stairs,
      rooms: [{ id: `r${level}`, name: 'ホール', type: 'hall', polygon: O4, labelPos: { x: 1000, y: 1000 }, area: 100 }],
      walls: O4.map((a, i) => ({ id: `w${level}${i}`, a, b: O4[(i + 1) % 4], thickness: 150, exterior: true, outsideSign: 1 as const })),
    });
    const [s] = read('UP', 1);
    const m: BuildingModel = { name: 't', floors: [fl(1, [s]), fl(2, [])], northAngleDeg: 0, report: { pages: 1, scaleDenominator: 100, mmPerPt: 0.35, scaleSource: 'text', wallThicknesses: [], warnings: [], timingsMs: {} } };
    const treadPts = (mm: BuildingModel) => {
      const g3 = buildBuilding(mm, { exterior: exteriorById('hl-jolypat-grey') }).mb.build(() => new THREE.MeshBasicMaterial());
      const pts: { x: number; y: number }[] = [];
      for (const mesh of g3.children as THREE.Mesh[]) {
        if (!mesh.name.startsWith('int.stairs')) continue;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) pts.push({ x: pos.getX(i) * 1000, y: pos.getZ(i) * 1000 });
      }
      return pts;
    };
    const pts = treadPts(m);
    expect(pts.length).toBeGreaterThan(100);
    // 傾きを戻すと、どの点も階段の四角の中（踏板の出 60mm まで）
    const out = (p: { x: number; y: number }) => { const q = tiltPoint(s, p, true); return q.x < s.minX - 60 || q.x > s.maxX + 60 || q.y < s.minY - 60 || q.y > s.maxY + 60; };
    expect(pts.filter(out)).toHaveLength(0);
    // 傾きの無い階段なら、四角の隅まで届く（＝ 回していることの確かめ）
    expect(treadPts({ ...m, floors: [fl(1, [{ ...s, tilt: undefined }]), fl(2, [])] }).filter(out).length).toBeGreaterThan(0);
  });
});

describe('階段の脇の手すり壁（木の色の帯）', () => {
  const stair: Stair = { id: 's', minX: 1000, maxX: 1900, minY: 1000, maxY: 3700, kind: 'straight', entry: 's', goesUp: false };
  const band = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const hall = room('h', 'ホール', 'hall', 0, 0, 5000, 5000);
  const side = band(895, 950, 1000, 3700);
  it('脇の辺に沿った帯の外側がホール → 手すり壁。昇り口の辺・もう壁のある所・外側が吹抜は読まない', () => {
    expect(stairSideRails([side], [stair], [], [hall])).toEqual([{ a: { x: 947.5, y: 950 }, b: { x: 947.5, y: 3700 }, thickness: 105 }]);
    expect(stairSideRails([band(950, 3700, 1950, 3805)], [stair], [], [hall])).toEqual([]);
    expect(stairSideRails([side], [stair], [{ a: { x: 950, y: 900 }, b: { x: 950, y: 3800 }, thickness: 130 }], [hall])).toEqual([]);
    expect(stairSideRails([side], [stair], [], [{ ...hall, type: 'void' }])).toEqual([]);
    no('STAIR_BAND_RAIL');
    expect(stairSideRails([side], [stair], [], [hall])).toEqual([]);
  });
});

describe('図面に無い戸を作らない', () => {
  // 横 3 室: 廊下（幅 910）｜物入｜洋室
  const W = (id: string, ax: number, ay: number, bx: number, by: number): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 130, exterior: false });
  const walls = [W('n', 0, 0, 7280, 0), W('s', 0, 3640, 7280, 3640), W('w', 0, 0, 0, 3640), W('m', 910, 0, 910, 3640), W('k', 3640, 0, 3640, 3640), W('e', 7280, 0, 7280, 3640)];
  const rooms = (name: string, type: Room['type'] = 'storage') => [room('h', 'ホール', 'hall', 0, 0, 910, 3640), room('c', name, type, 910, 0, 3640, 3640), room('b', '洋室', 'bedroom', 3640, 0, 7280, 3640)];
  const drawn: Opening = { id: 'd', wallId: 's', kind: 'door', t0: 100, t1: 800, sill: 0, height: 2000, confidence: 0.95 } as Opening;
  const run = (name: string, marksDoors: boolean, have: Opening[] = [drawn], type: Room['type'] = 'storage') => {
    const ops = [...have];
    const rs = rooms(name, type);
    const notes = ensureOpenings(walls, ops, rs, 1, { marksDoors });
    return { made: ops.slice(have.length).filter((o) => o.wallId === 'm' || o.wallId === 'k'), closet: rs[1], notes };
  };
  it('戸に印を付ける家の、四方が壁の物入: 戸を作らず要確認（印の無い家は今までどおり引戸を推定）', () => {
    const got = run('物入', true);
    expect(got.closet.doorNotDrawn).toBe(true);
    expect(got.notes.join()).toContain('図面に戸が描かれていない');
    expect(got.made.filter((o) => o.kind === 'sliding')).toHaveLength(0);
    expect(run('物入', false).made[0].kind).toBe('sliding');
    no('DRAWN_DOORS_ONLY');
    expect(run('物入', true).closet.doorNotDrawn).toBeUndefined();
  });
  it('中に入る収納・戸を 1 つも描いていない階は、幅 780 の戸を推定で置く', () => {
    for (const [name, have] of [['WIC', [drawn]], ['物入', []]] as [string, Opening[]][]) {
      const { made, closet } = run(name, true, have);
      expect(closet.doorNotDrawn).toBeUndefined();
      expect([made[0].kind, Math.round(made[0].t1 - made[0].t0)]).toEqual(['door', 780]);
    }
  });
  it('壁の半分にしか掛からず、面からはみ出す白い帯は開口にしない', () => {
    const wallSegs = [seg(0, 0, 6000, 0), seg(0, 106, 6000, 106), seg(0, 0, 0, 106), seg(6000, 0, 6000, 106)].map((s) => ({ ...s, source: 'stroke' as const }));
    const strip = band0(2000, -17, 4400, 56);
    const n = (mask: { x: number; y: number }[]) => detectWalls(wallSegs as never, [], { minThickness: 90 }, [mask]).openings.length;
    expect(n(strip)).toBe(0);
    expect(n(band0(2000, 0, 3700, 106))).toBe(1);
    no('HALF_MASK');
    expect(n(strip)).toBe(1);
  });
});

describe('戸の種類と幅', () => {
  const w: Wall = { id: 'w', a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, thickness: 130, exterior: false };
  const slide = (t0: number, t1: number): Opening => ({ id: 'o', wallId: 'w', kind: 'sliding', t0, t1, sill: 0, height: 2000, confidence: 0.9 }) as Opening;
  // 1/4 円の 3 次曲線（中心 c、角度 a0 → a0+90 度）
  const quarter = (cx: number, cy: number, r: number, a0: number) => {
    const at = (a: number, k = 0) => ({ x: cx + r * (Math.cos(a) - k * Math.sin(a)), y: cy + r * (Math.sin(a) + k * Math.cos(a)) });
    const K = 0.5523;
    return { p0: at(a0), p1: at(a0, K), p2: at(a0 + Math.PI / 2, -K), p3: at(a0 + Math.PI / 2) };
  };
  it('戸先の道すじが壁をはさんだ半円 → 吊元から戸先までの開き戸', () => {
    const arcs = [quarter(1000, 0, 850, -Math.PI / 2), quarter(1000, 0, 850, 0)] as never;
    const run = () => {
      const o = slide(900, 2150);
      freeSwingDoors([w], [o], arcs);
      return [o.kind, Math.round(o.t0), Math.round(o.t1), o.hingeAtStart];
    };
    expect(run()).toEqual(['door', 1000, 1850, true]);
    // 片側だけの 1/4 円は、ふつうの開き戸の読みに任せる
    const one = slide(900, 2150);
    expect(freeSwingDoors([w], [one], [arcs[0]] as never)).toBe(0);
    no('FREE_SWING');
    expect(run()[0]).toBe('sliding');
  });
  it('端を重ねて並ぶ同じ長さの板 3 枚 → 並びの端から端までの引戸（2 枚なら触らない）', () => {
    const leaf = (k: number) => ({ ...seg(500 + k * 850, 20 * k - 20, 500 + k * 850 + 900, 20 * k - 20), source: 'stroke' as const });
    const run = (n: number) => {
      const o = slide(500, 2200);
      panelRunSliding([w], [o], Array.from({ length: n }, (_, k) => leaf(k)) as never);
      return [Math.round(o.t0), Math.round(o.t1)];
    };
    expect(run(3)).toEqual([500, 3100]);
    expect(run(2)).toEqual([500, 2200]);
    no('PANEL_RUN');
    expect(run(3)).toEqual([500, 2200]);
  });
});

describe('部屋の範囲と名前', () => {
  const setup = (kind: Opening['kind']) => {
    const rooms = [room('a', 'ホール', 'hall', 0, 0, 3000, 1500), { ...room('b', 'ホール', 'hall', 0, 1500, 1500, 3000), inferred: true }];
    const walls: Wall[] = [{ id: 'm', a: { x: 0, y: 1500 }, b: { x: 1500, y: 1500 }, thickness: 130, exterior: false }];
    const ops = [{ id: 'o', wallId: 'm', kind, t0: 0, t1: 1500, sill: 0, height: 2100 } as Opening];
    joinSplitHalls(rooms, walls, ops, []);
    return { rooms, walls, ops };
  };
  it('戸の無い開口だけで分かれた推定のホールは、名前のあるホールと 1 つにする（戸があれば分けたまま）', () => {
    const got = setup('open');
    expect(got.rooms).toHaveLength(1);
    expect(got.rooms[0].area).toBeCloseTo(6.75, 2);
    expect(insideLoops({ x: 700, y: 2500 }, [got.rooms[0].polygon])).toBe(true);
    expect(insideLoops({ x: 2500, y: 2500 }, [got.rooms[0].polygon])).toBe(false);
    expect([got.walls.length, got.ops.length]).toEqual([0, 0]);
    expect(setup('door').rooms).toHaveLength(2);
    no('HALL_JOIN');
    expect(setup('open').rooms).toHaveLength(2);
  });
  it('階段も「階段」の字も無い、タイルの目地の区画は土間', () => {
    const tiles = [300, 600, 900, 1200, 1500].flatMap((t) => [{ ...seg(t, 0, t, 1800), source: 'stroke' }, { ...seg(0, t, 1800, t), source: 'stroke' }]);
    const run = (texts: { str: string; x: number; y: number }[]) => {
      const rooms = [room('a', '階段', 'stairs', 0, 0, 1800, 1800), room('b', '階段', 'stairs', 1800, 0, 2700, 3600)];
      domaBeforeStairs(rooms, [{ minX: 1800, maxX: 2700, minY: 0, maxY: 3600 } as Stair], texts, tiles);
      return rooms.map((r) => r.name);
    };
    expect(run([])).toEqual(['土間', '階段']);
    expect(run([{ str: '階段', x: 900, y: 900 }])).toEqual(['階段', '階段']);
    no('DOMA_BEFORE_STAIRS');
    expect(run([])).toEqual(['階段', '階段']);
  });
  it('推定のパントリーに同じ椅子が 2 脚 → 書斎', () => {
    const run = (n: number) => {
      const r = { ...room('p', 'パントリー', 'storage', 0, 0, 1800, 3600), inferred: true };
      studyWithChairs([r], [cand(200, 500, 700, 1000, 'p'), cand(200, 1800, 700, 2300, 'p')].slice(0, n) as never);
      return r.name;
    };
    expect([run(2), run(1)]).toEqual(['書斎', 'パントリー']);
    no('CHAIR_STUDY');
    expect(run(2)).toBe('パントリー');
  });
});

describe('斜めの上の階の際の屋根', () => {
  it('上の階の斜めの壁の外に残る三角まで、下の階の屋根が続く', () => {
    const lo = { level: 0, outline: [[{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 2500 }, { x: 10000, y: 8000 }, { x: 0, y: 8000 }]], rooms: [], walls: [], openings: [], stairs: [] } as unknown as Floor;
    const hi = { level: 1, outline: [[{ x: 0, y: 0 }, { x: 7000, y: 0 }, { x: 5000, y: 8000 }, { x: 0, y: 8000 }]], rooms: [], walls: [], openings: [], stairs: [] } as unknown as Floor;
    const holes = () => {
      const g2 = floorGrid([lo, hi], 0);
      const polys = maskComponents(g2.xs, g2.zs, g2.mask).flatMap((c) => {
        const m = new Uint8Array(g2.nx * g2.nz);
        for (const k of c.cells) m[k] = 1;
        return [...c.rects.map((r) => band0(r.minX, r.minY, r.maxX, r.maxY)), ...upperWedges(g2, m, [hi.outline], () => false)];
      });
      let n = 0;
      for (let x = 53; x < 10000; x += 100) for (let y = 53; y < 8000; y += 100) if (!insideLoops({ x, y }, hi.outline) && !polys.some((q) => insideLoops({ x, y }, [q]))) n++;
      return n;
    };
    expect(holes()).toBe(0);
    no('ROOF_WEDGES');
    no('SLANT_SPLIT'); // 上の階の斜めの辺でも升目を細かくするので、三角の穴そのものも小さくなった（core/rects.ts）
    expect(holes()).toBeGreaterThan(50);
  });
});

describe('斜めの外形の際の、横に長い升目', () => {
  it('反対の端が建物から遠い升目には屋根を掛けない（細い棒が突き出ない）', () => {
    const own = [[{ x: 4000, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 5000 }, { x: 2500, y: 5000 }]];
    const far = () => {
      const q = gridOfLoops(own, [[band0(0, 5000, 10000, 9000)]]);
      let n = 0;
      for (let i = 0; i < q.nx; i++) for (let j = 0; j < q.nz; j++) if (q.mask[j * q.nx + i] && q.xs[i] < 800) n++;
      return n;
    };
    expect(far()).toBe(0);
    no('ROOF_FAR_CELL');
    expect(far()).toBeGreaterThan(0);
  });
});

describe('図面の軒先の線から読んだ屋根', () => {
  // 1 階 6,000×8,000。上の階は左半分。右の外 455 まで軒先の線
  const model = (): BuildingModel =>
    ({
      id: 'm', name: 'm', northAngleDeg: 0, meta: {}, warnings: [],
      floors: [
        { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [band0(0, 0, 6000, 8000)], rooms: [], walls: [], openings: [], stairs: [] },
        { level: 2, elevation: 3400, height: 2900, ceilingHeight: 2400, outline: [band0(0, 0, 3000, 8000)], rooms: [], walls: [], openings: [], stairs: [] },
      ],
      roofPatches: [{ id: 'E1', level: 1, at: { x: 6200, y: 2000 }, loop: [{ x: 3000, y: -1000 }, { x: 6455, y: -1000 }, { x: 6455, y: 8000 }, { x: 6000, y: 8000 }, { x: 6000, y: 0 }, { x: 3000, y: 0 }], high: 'w', source: 'plan' }],
    }) as unknown as BuildingModel;
  it('隣の屋根と同じ向きなら、段の無いひと続きの面にする', () => {
    const step = () => {
      const o = buildRoofs(model(), exteriorById('hl-jolypat-grey'), 'shed').mb.build(() => new THREE.MeshBasicMaterial({ side: 2 }));
      o.updateMatrixWorld(true);
      const y = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 40, z), new THREE.Vector3(0, -1, 0)).intersectObject(o, true)[0].point.y;
      // 同じ x（同じ流れの位置）で、足した屋根と元の屋根の高さの差
      return Math.abs(y(5, -0.5) - y(5, 4));
    };
    expect(step()).toBeLessThan(0.006);
    // 境に鼻隠し（縁の色の線）を張らない
    const rims = () => {
      const o = buildRoofs(model(), exteriorById('hl-jolypat-grey'), 'shed').mb.build((k) => Object.assign(new THREE.MeshBasicMaterial({ side: 2 }), { name: k }));
      o.updateMatrixWorld(true);
      // 足した屋根の側から境（z = 0）へ、面のすぐ下を水平に見る
      const top = new THREE.Raycaster(new THREE.Vector3(5, 40, -0.05), new THREE.Vector3(0, -1, 0)).intersectObject(o, true)[0].point.y;
      return new THREE.Raycaster(new THREE.Vector3(5, top - 0.03, -0.05), new THREE.Vector3(0, 0, 1), 0, 0.055).intersectObject(o, true).length;
    };
    expect(rims()).toBe(0);
    no('ROOF_CONTINUE');
    expect(rims()).toBeGreaterThan(0);
    expect(step()).toBeGreaterThan(0.015);
  });
  it('四角ごとに張る作り方に戻すときは、継ぎ目の下に同じ色の面を敷く', () => {
    const m = model();
    m.roofPatches = [];
    m.floors = m.floors.slice(0, 1);
    const layers = () => {
      const o = buildRoofs(m, exteriorById('hl-jolypat-grey'), 'shed').mb.build(() => new THREE.MeshBasicMaterial({ side: 2 }));
      o.updateMatrixWorld(true);
      const h = new THREE.Raycaster(new THREE.Vector3(3, 40, 4.1), new THREE.Vector3(0, -1, 0)).intersectObject(o, true);
      return h.filter((q) => h[0].point.y - q.point.y < 0.01).map((q) => q.point.y);
    };
    expect(Math.max(...layers()) - Math.min(...layers())).toBe(0);
    no('ROOF_OUTLINE');
    expect(Math.max(...layers()) - Math.min(...layers())).toBeCloseTo(0.005, 3);
    no('ROOF_UNDERLAY');
    expect(Math.max(...layers()) - Math.min(...layers())).toBe(0);
  });
  it('外形の外の屋根も、見積の屋根・軒天の面積に入れる（軒の出の帯と重なる分は 2 度数えない）', () => {
    const m = model();
    // 3,000×1,000 ＋ 455×9,000
    expect(addedRoofArea(m, 0)).toBeCloseTo(7.1, 0);
    expect(addedRoofArea(m, 0.6)).toBeLessThan(2.2);
    const roof = () => takeoff(m, { roofType: 'shed', eavesMm: 0, pitch: 0, grade: 'M' } as never);
    const after = roof();
    m.roofPatches![0].omit = true;
    expect(addedRoofArea(m, 0)).toBe(0);
    m.roofPatches![0].omit = undefined;
    no('ADDED_ROOF_AREA');
    const before = roof();
    expect(after.roofArea - before.roofArea).toBeGreaterThan(6.5);
    expect(after.soffitArea - before.soffitArea).toBeGreaterThan(6.5);
    expect(after.insulArea).toBe(before.insulArea);
  });
});
