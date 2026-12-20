import { describe, expect, it } from 'vitest';
import { doorlessInferredPorches, findBalconyGaps, looksLikeTreeCourt, markCourtWallsContinuingUp, refineBalconyEdges, type ZoneRoom, type ZoneWall } from '../src/parser/outdoorZones';
import { dashedDoubleLines, dropBrokenLines, findBalconyRails } from '../src/parser/balconyRails';
import * as THREE from 'three';
import { buildBuilding } from '../src/scene/building';
import { exteriorById } from '../src/styles/presets';
import type { BuildingModel, Floor, Room, Vec2, Wall } from '../src/core/types';
import { pointInPolygon } from '../src/core/geometry';

/**
 * 屋外の区画（バルコニー・庭）の縁の読み分け。図面はすべて合成（お客様の図面は使わない）
 */
const P = (x: number, y: number): Vec2 => ({ x, y });
const Ln = (x0: number, y0: number, x1: number, y1: number) => ({ a: P(x0, y0), b: P(x1, y1) });

/** 作業用の壁（a → b、t0 = 0、開口は a からの距離） */
function zw(x0: number, y0: number, x1: number, y1: number, openings: ZoneWall['openings'] = [], d = 120): ZoneWall {
  const L = Math.hypot(x1 - x0, y1 - y0);
  const u = { x: (x1 - x0) / L, y: (y1 - y0) / L };
  return { a: P(x0, y0), b: P(x1, y1), u, n: { x: -u.y, y: u.x }, d, t0: 0, t1: L, openings, joinedA: true, joinedB: true };
}
/** 壁の両面に通る、同じ色の塗りの輪郭（壁の太さの塗りで描いた壁） */
function fillOf(w: ZoneWall, color = '#808080') {
  const h = w.d / 2;
  return [1, -1].map((s) => ({ a: P(w.a.x + w.n.x * h * s, w.a.y + w.n.y * h * s), b: P(w.b.x + w.n.x * h * s, w.b.y + w.n.y * h * s), color }));
}
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];

/**
 * 居室 [0..5000]×[0..4000] の東にバルコニー [5000..7000]×[0..4000]。
 * 外まわり: 北の辺は壁の太さの塗り（袖壁）、東の辺は細い線だけ（そこに「窓」が読めている）、南の辺は細い線から補った手すり
 */
function balconyCase() {
  const room: ZoneRoom & { polygon: Vec2[] } = { id: 'r1', name: '居室', type: 'bedroom', polygon: rect(0, 0, 5000, 4000) };
  const bal: ZoneRoom & { polygon: Vec2[] } = { id: 'b1', name: 'バルコニー', type: 'balcony', polygon: rect(5000, 0, 7000, 4000) };
  const wWest = zw(0, 0, 0, 4000);
  const wNorthRoom = zw(0, 0, 5000, 0);
  const wSouthRoom = zw(0, 4000, 5000, 4000);
  const wBetween = zw(5000, 0, 5000, 4000, [{ t0: 1200, t1: 2800, kind: 'window' }]);
  const wNorth = zw(5000, 0, 7000, 0);
  const wEast = zw(7000, 0, 7000, 4000, [{ t0: 1000, t1: 3000, kind: 'window' }]);
  const wSouth = zw(5000, 4000, 7000, 4000);
  const walls = [wWest, wNorthRoom, wSouthRoom, wBetween, wNorth, wEast, wSouth];
  const fillSegs = [wWest, wNorthRoom, wSouthRoom, wBetween, wNorth].flatMap((w) => fillOf(w));
  const rooms = [room, bal];
  const roomAt = (p: Vec2) => rooms.find((r) => pointInPolygon(p, r.polygon)) ?? null;
  const ctx = { roomAt, isOutside: (p: Vec2) => !roomAt(p), fillSegs, isRailWall: (w: ZoneWall) => w === wSouth, res: 20 };
  return { walls, ctx, wNorth, wEast, wSouth, wBetween, rooms, roomAt };
}

describe('バルコニーの外まわり: 細い線の手すりと、壁の太さの壁を読み分ける（refineBalconyEdges）', () => {
  it('細い線の辺に読めていた窓は外して手すりに、塗りの辺は壁に。部屋との間の窓はそのまま', () => {
    const c = balconyCase();
    const res = refineBalconyEdges(c.walls, c.ctx);
    expect(c.wEast.balconyEdge).toBe('rail');
    expect(c.wEast.openings).toEqual([]);
    expect(c.wSouth.balconyEdge).toBe('rail');
    expect(c.wNorth.balconyEdge).toBe('wall');
    // バルコニーへ出る窓（部屋との間の壁）は残る。この壁には印を付けない
    expect(c.wBetween.openings.length).toBe(1);
    expect(c.wBetween.balconyEdge).toBeUndefined();
    expect(res.windowsDropped).toBe(1);
    expect(res.railMm).toBeGreaterThan(5500);
    expect(res.wallMm).toBeGreaterThan(1700);
    expect(res.byRoom.get('b1')?.windows).toBe(1);
  });

  it('全周が壁の太さで描かれたバルコニー（細い線の手すりが無い）は、腰壁か壁か分からないので印を付けない', () => {
    const c = balconyCase();
    // 東・南も塗りで描く。東の「窓」も無い
    c.wEast.openings = [];
    c.ctx.fillSegs.push(...fillOf(c.wEast), ...fillOf(c.wSouth));
    c.ctx.isRailWall = () => false;
    const res = refineBalconyEdges(c.walls, c.ctx);
    expect(c.walls.every((w) => !w.balconyEdge)).toBe(true);
    expect(res.railMm + res.wallMm).toBe(0);
  });

  it('1 本の壁の途中で、塗りの壁から細い線の手すりに変わる: そこで壁を切る（番号は元の壁が 1 つ目）', () => {
    const c = balconyCase();
    // 東の辺: 北の 1500 だけ塗り（袖壁）、残りは細い線。窓の読み違いは無い
    c.wEast.openings = [];
    const stub = zw(7000, 0, 7000, 1500);
    c.ctx.fillSegs.push(...fillOf(stub));
    const n0 = c.walls.length;
    refineBalconyEdges(c.walls, c.ctx);
    expect(c.walls.length).toBe(n0 + 1);
    expect(c.wEast.balconyEdge).toBe('wall');
    expect(Math.abs(c.wEast.b.y - 1500)).toBeLessThan(120);
    const rest = c.walls[n0];
    expect(rest.balconyEdge).toBe('rail');
    expect(rest.b.y).toBe(4000);
    expect(Math.abs(rest.a.y - c.wEast.b.y)).toBeLessThan(1);
  });

  it('庭（中庭）の囲いは対象外', () => {
    const c = balconyCase();
    c.rooms[1].name = '中庭';
    const res = refineBalconyEdges(c.walls, c.ctx);
    expect(res.railMm + res.wallMm).toBe(0);
    expect(c.wEast.openings.length).toBe(1);
  });
});

describe('バルコニーと部屋の境に壁も窓も描かれていない（findBalconyGaps）', () => {
  it('境に外壁を補い、ほかに出入口が無ければ掃き出し窓を中央に 1 つ', () => {
    const c = balconyCase();
    const walls = c.walls.filter((w) => w !== c.wBetween);
    const gaps = findBalconyGaps(c.rooms, walls, c.roomAt);
    expect(gaps.length).toBe(1);
    const g = gaps[0];
    expect(g.balcony).toBe('バルコニー');
    expect(g.room).toBe('居室');
    expect(Math.abs(g.a.x - 5000)).toBeLessThan(1);
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y);
    expect(L).toBeGreaterThan(3000);
    expect(g.window).not.toBeNull();
    const [w0, w1] = g.window!;
    expect(w1 - w0).toBe(1650);
    expect(Math.abs((w0 + w1) / 2 - L / 2)).toBeLessThan(1);
  });

  it('壁が描かれていれば何も補わない。別の壁に出入口があれば、壁だけ補って窓は補わない', () => {
    const c = balconyCase();
    expect(findBalconyGaps(c.rooms, c.walls, c.roomAt)).toEqual([]);
    // 境の壁を南半分だけにする（北半分 2000 は描かれていない）。南半分に窓がある
    const half = zw(5000, 2000, 5000, 4000, [{ t0: 400, t1: 1600, kind: 'window' }]);
    const walls = [...c.walls.filter((w) => w !== c.wBetween), half];
    const gaps = findBalconyGaps(c.rooms, walls, c.roomAt);
    expect(gaps.length).toBe(1);
    expect(gaps[0].window).toBeNull();
  });
});

describe('木の記号だけがある室名の無い区画は庭（looksLikeTreeCourt）', () => {
  const poly = rect(0, 0, 2000, 3000);
  const tree = { kind: 'plant', x: 1000, y: 1500, w: 900, h: 900 };
  const around = [zw(0, 0, 2000, 0), zw(2000, 0, 2000, 3000), zw(0, 3000, 2000, 3000), zw(0, 0, 0, 3000, [{ t0: 500, t1: 2500, kind: 'window' }])];

  it('木があり、窓と壁だけに囲まれている → 庭', () => {
    expect(looksLikeTreeCourt(poly, 6, [tree], around)).toBe(true);
  });
  it('戸・通り口が面している（人が通る部屋）→ 庭にしない', () => {
    const withDoor = [...around.slice(0, 3), zw(0, 0, 0, 3000, [{ t0: 500, t1: 1300, kind: 'door' }])];
    expect(looksLikeTreeCourt(poly, 6, [tree], withDoor)).toBe(false);
    const withOpen = [...around.slice(0, 3), zw(0, 0, 0, 3000, [{ t0: 500, t1: 1300, kind: 'open' }])];
    expect(looksLikeTreeCourt(poly, 6, [tree], withOpen)).toBe(false);
  });
  it('家具・設備の記号がある／木が小さい（鉢植え）／木が無い／広すぎる → 庭にしない', () => {
    expect(looksLikeTreeCourt(poly, 6, [tree, { kind: 'sofa', x: 500, y: 500, w: 800, h: 800 }], around)).toBe(false);
    expect(looksLikeTreeCourt(poly, 6, [{ ...tree, w: 400, h: 400 }], around)).toBe(false);
    expect(looksLikeTreeCourt(poly, 6, [], around)).toBe(false);
    expect(looksLikeTreeCourt(poly, 60, [tree], around)).toBe(false);
  });
});

describe('庭の囲いの上に、上の階でも壁が描かれている（markCourtWallsContinuingUp）', () => {
  // 家 [0..5000]×[0..4000] の東に庭 [5000..6000]×[1000..3000]。庭の東に塀、南北に短い袖壁
  const house = { polygon: rect(0, 0, 5000, 4000) };
  const court = { polygon: rect(5000, 1000, 6000, 3000) };
  const mk = () => ({
    fence: { a: P(6000, 1000), b: P(6000, 3000), thickness: 120 } as { a: Vec2; b: Vec2; thickness: number; balconyEdge?: 'rail' | 'wall' },
    stub: { a: P(5000, 1000), b: P(6000, 1000), thickness: 120 } as { a: Vec2; b: Vec2; thickness: number; balconyEdge?: 'rail' | 'wall' },
    houseWall: { a: P(5000, 0), b: P(5000, 4000), thickness: 120 } as { a: Vec2; b: Vec2; thickness: number; balconyEdge?: 'rail' | 'wall' },
  });

  it('上の階の同じ線の上に壁がある塀だけに印が付く（家の外壁・上に壁の無い袖壁には付かない）', () => {
    const w = mk();
    const n = markCourtWallsContinuingUp([w.fence, w.stub, w.houseWall], [house, court], [court], [Ln(6010, 900, 6010, 3100), Ln(5000, 0, 5000, 4000)]);
    expect(n).toBe(1);
    expect(w.fence.balconyEdge).toBe('wall');
    expect(w.stub.balconyEdge).toBeUndefined();
    expect(w.houseWall.balconyEdge).toBeUndefined();
  });
  it('上の階の壁が離れている・短い → 付けない', () => {
    const w = mk();
    expect(markCourtWallsContinuingUp([w.fence], [house, court], [court], [Ln(6400, 1000, 6400, 3000), Ln(6000, 1000, 6000, 1800)])).toBe(0);
    expect(w.fence.balconyEdge).toBeUndefined();
  });
});

describe('戸の面していない推定のポーチは、ただの屋外（doorlessInferredPorches）', () => {
  // 家の入隅 [0..1820]×[0..1820] が「推定のポーチ」。東の壁 x=1820・南の壁 y=1820 に囲まれる
  const porch = { name: 'ポーチ', type: 'porch', inferred: true, polygon: rect(0, 0, 1820, 1820) };
  const walls = [
    { id: 'e', a: P(1820, 0), b: P(1820, 1820), thickness: 160 },
    { id: 's', a: P(0, 1820), b: P(1820, 1820), thickness: 160 },
    { id: 'far', a: P(5000, 0), b: P(5000, 3000), thickness: 160 },
  ];
  it('窓だけが面している・戸が離れた壁にある → 外す', () => {
    const ops = [
      { wallId: 'e', kind: 'window', t0: 300, t1: 1500 },
      { wallId: 'far', kind: 'entrance', t0: 500, t1: 1400 },
    ];
    expect(doorlessInferredPorches([porch], walls, ops)).toEqual([0]);
  });
  it('玄関戸・引戸・通り口が面している → ポーチのまま', () => {
    for (const kind of ['entrance', 'door', 'sliding', 'open']) expect(doorlessInferredPorches([porch], walls, [{ wallId: 's', kind, t0: 400, t1: 1300 }])).toEqual([]);
  });
  it('室名のあるポーチ（推定でない）・ポーチ以外は対象外', () => {
    expect(doorlessInferredPorches([{ ...porch, inferred: false }, { ...porch, type: 'balcony', name: '中庭' }], walls, [])).toEqual([]);
  });
});

describe('二重の破線の手すり（dashedDoubleLines・findBalconyRails）', () => {
  /** x0..x1 を、長さ 50・すき間 50 の短い実線の列にする */
  const dashes = (x0: number, x1: number, y: number) => {
    const out: { a: Vec2; b: Vec2 }[] = [];
    for (let x = x0; x + 50 <= x1; x += 100) out.push(Ln(x, y, x + 50, y));
    return out;
  };

  it('平行に並ぶ 2 本の破線だけを返す。1 本だけの破線（軒先・上の階の輪郭）は返さない', () => {
    const pair = dashedDoubleLines([...dashes(0, 2000, 0), ...dashes(0, 2000, 60)]);
    expect(pair.length).toBe(2);
    for (const l of pair) expect(Math.abs(l.b.x - l.a.x)).toBeGreaterThan(1800);
    expect(dashedDoubleLines(dashes(0, 2000, 0))).toEqual([]);
    // 離れすぎ（200mm 超）は対にしない
    expect(dashedDoubleLines([...dashes(0, 2000, 0), ...dashes(0, 2000, 400)])).toEqual([]);
    // 線種が破線の線（1 本の線として来る）どうしも対にする
    expect(dashedDoubleLines([], [Ln(0, 0, 2000, 0), Ln(0, 60, 2000, 60)]).length).toBe(2);
  });

  // 家 [0..5460]×[0..5460] の北に、東西の袖壁にはさまれたバルコニー [1820..3640]×[-1820..0]。北の縁は二重の破線
  const W = (x0: number, y0: number, x1: number, y1: number, d = 106) => ({ a: P(x0, y0), b: P(x1, y1), d });
  const walls = [W(0, 0, 5460, 0), W(5460, 0, 5460, 5460), W(0, 5460, 5460, 5460), W(0, 0, 0, 5460), W(1820, -1820, 1820, 0), W(3640, -1820, 3640, 0)];
  const bbox = { minX: 0, minY: -1820, maxX: 5460, maxY: 5460 };
  const label = P(2730, -900);
  const rail = [...dashes(1820, 3640, -1820), ...dashes(1820, 3640, -1770)];

  it('二重の破線で囲まれた室名: 手すりを 1 本足し、破線で囲めたことを残す', () => {
    const found = findBalconyRails({ bbox, labels: [label], walls, wallPolys: [], closers: [], lines: rail });
    expect(found.length).toBe(1);
    expect(found[0].dashed).toBe(true);
    expect(found[0].rails.length).toBe(1);
    expect(found[0].area).toBeGreaterThan(2.6);
    expect(found[0].area).toBeLessThan(3.6);
    expect(Math.abs(found[0].rails[0].a.y + 1795)).toBeLessThan(40);
  });

  it('破線が 1 本だけなら囲まない。切り替え __NO_DASHED_RAILS で元の動き', () => {
    expect(findBalconyRails({ bbox, labels: [label], walls, wallPolys: [], closers: [], lines: dashes(1820, 3640, -1820) })).toEqual([]);
    const g = globalThis as { __NO_DASHED_RAILS?: boolean };
    g.__NO_DASHED_RAILS = true;
    try {
      expect(findBalconyRails({ bbox, labels: [label], walls, wallPolys: [], closers: [], lines: rail })).toEqual([]);
    } finally {
      delete g.__NO_DASHED_RAILS;
    }
  });
});

describe('柱の印で切れた壁の面の線と一直線に並ぶ手すりの線（dropBrokenLines）', () => {
  // 壁の面の線が柱の印で 4 つに切れ（300mm ずつ・すき間 100）、その延長に長い手すりの線（2700）が続く
  const lines = [Ln(0, 0, 300, 0), Ln(400, 0, 700, 0), Ln(800, 0, 1100, 0), Ln(1200, 0, 1500, 0), Ln(1600, 0, 4300, 0)];

  it('長い実線は破線の列に巻き込まれずに残る', () => {
    const kept = dropBrokenLines(lines);
    expect(kept.some((l) => Math.abs(l.b.x - l.a.x) > 2500)).toBe(true);
    expect(kept.some((l) => Math.abs(l.b.x - l.a.x) < 400)).toBe(false);
  });
  it('切り替え __NO_RAIL_LONG_LINE で元の動き（列ごと落とす）', () => {
    const g = globalThis as { __NO_RAIL_LONG_LINE?: boolean };
    g.__NO_RAIL_LONG_LINE = true;
    try {
      expect(dropBrokenLines(lines).some((l) => Math.abs(l.b.x - l.a.x) > 2500)).toBe(false);
    } finally {
      delete g.__NO_RAIL_LONG_LINE;
    }
  });
});

describe('3D: バルコニーの縁・庭の囲いの壁の高さ（balconyEdge）', () => {
  const style = exteriorById('hl-jolypat-grey');
  const report = { pages: 1, scaleDenominator: 100, mmPerPt: 0.3528, scaleSource: 'text' as const, wallThicknesses: [], warnings: [], timingsMs: {} };
  const wall = (id: string, x0: number, y0: number, x1: number, y1: number, exterior: boolean, extra: Partial<Wall> = {}): Wall => ({ id, a: P(x0, y0), b: P(x1, y1), thickness: 120, exterior, ...(exterior ? { outsideSign: 1 as const } : {}), ...extra });
  const room = (id: string, name: string, type: Room['type'], polygon: Vec2[]): Room => ({ id, name, type, polygon, labelPos: P((polygon[0].x + polygon[2].x) / 2, (polygon[0].y + polygon[2].y) / 2), area: 8 });
  const box = (o: Vec2[], prefix: string): Wall[] => [wall(`${prefix}n`, o[0].x, o[0].y, o[1].x, o[1].y, true, { outsideSign: -1 }), wall(`${prefix}e`, o[1].x, o[1].y, o[2].x, o[2].y, true, { outsideSign: -1 }), wall(`${prefix}s`, o[2].x, o[2].y, o[3].x, o[3].y, true, { outsideSign: -1 }), wall(`${prefix}w`, o[3].x, o[3].y, o[0].x, o[0].y, true, { outsideSign: -1 })];
  /** 壁の面の頂点のうち、条件に合うものの最高点 (m) */
  function topWhere(m: BuildingModel, pick: (x: number, z: number) => boolean): number {
    const { mb } = buildBuilding(m, { exterior: style });
    const g = mb.build(() => new THREE.MeshBasicMaterial());
    let top = -Infinity;
    for (const mesh of g.children as THREE.Mesh[]) {
      if (!/^(ext\.|int\.)(wall|accent)/.test(mesh.name)) continue;
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) if (pick(pos.getX(i), pos.getZ(i))) top = Math.max(top, pos.getY(i));
    }
    return top;
  }

  /** 2 階: 居室 [0..5000] の東にバルコニー [5000..7000]。バルコニーの東の辺（x = 7000）に印を付ける */
  function balconyModel(edge: Wall['balconyEdge']): BuildingModel {
    const o = rect(0, 0, 7000, 4000);
    const f1: Floor = { level: 1, elevation: 500, height: 2900, ceilingHeight: 2400, outline: [o], rooms: [room('a', 'LDK', 'ldk', o)], stairs: [], openings: [], walls: box(o, 'l') };
    const f2: Floor = {
      level: 2,
      elevation: 3400,
      height: 2900,
      ceilingHeight: 2400,
      outline: [o],
      rooms: [room('r', '洋室', 'bedroom', rect(0, 0, 5000, 4000)), room('b', 'バルコニー', 'balcony', rect(5000, 0, 7000, 4000))],
      stairs: [],
      openings: [],
      walls: [...box(rect(0, 0, 5000, 4000), 'u'), wall('bn', 5000, 0, 7000, 0, true, { outsideSign: -1 }), wall('be', 7000, 0, 7000, 4000, true, { outsideSign: -1, ...(edge ? { balconyEdge: edge } : {}) }), wall('bs', 7000, 4000, 5000, 4000, true, { outsideSign: -1 })],
    };
    return { name: 't', floors: [f1, f2], northAngleDeg: 0, report };
  }

  it("バルコニーの縁: 印が無い・'rail' は手すり壁（床から 1.1m）、'wall' は階の高さまで", () => {
    const east = (x: number, z: number) => Math.abs(x - 7) < 0.15 && z > -0.2 && z < 4.2;
    const plain = topWhere(balconyModel(undefined), east);
    const railTop = topWhere(balconyModel('rail'), east);
    const wallTop = topWhere(balconyModel('wall'), east);
    expect(plain).toBeGreaterThan(3.4 + 1.0);
    expect(plain).toBeLessThan(3.4 + 1.3);
    expect(Math.abs(railTop - plain)).toBeLessThan(0.01);
    expect(wallTop).toBeGreaterThan(3.4 + 2.2);
  });

  /** 1 階: 家 [0..5000] の東 1.5m に、庭を囲う独立した塀（x = 6500）。庭 [5000..6500]×[1000..3000] */
  function courtModel(edge: Wall['balconyEdge']): BuildingModel {
    const o = rect(0, 0, 5000, 4000);
    const f1: Floor = {
      level: 1,
      elevation: 500,
      height: 2900,
      ceilingHeight: 2400,
      outline: [o],
      rooms: [room('a', 'LDK', 'ldk', o), room('c', '中庭', 'balcony', rect(5000, 1000, 6500, 3000))],
      stairs: [],
      openings: [],
      walls: [...box(o, 'l'), wall('fence', 6500, 1000, 6500, 3000, false, edge ? { balconyEdge: edge } : {})],
    };
    return { name: 't', floors: [f1], northAngleDeg: 0, report };
  }

  it("庭の囲い: 上の階にも壁が続く塀（'wall'）は軒まで。印が無ければ今までどおり低い囲い", () => {
    const fence = (x: number, z: number) => Math.abs(x - 6.5) < 0.15 && z > 0.8 && z < 3.2;
    const plain = topWhere(courtModel(undefined), fence);
    const marked = topWhere(courtModel('wall'), fence);
    expect(plain).toBeLessThan(2.0);
    expect(marked).toBeGreaterThan(2.6);
  });
});
