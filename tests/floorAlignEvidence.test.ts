// 上下階の重ね位置を「根拠の数」で確かめる（parser/floorAlignEvidence）
// 合成した家で: 壁の重なりだけでは別の位置が良く見えるとき、用紙の上の図の並び・建築面積・階段がそろう位置へ動かす／
// 合っている位置は動かさない／僅差は動かさず要確認／階段が上の階の外壁をまたぐ位置は成り立たない
import { describe, expect, it } from 'vitest';
import { judgeFloorAlign, type AlignSide } from '../src/parser/floorAlignEvidence';
import { wallFitRatio } from '../src/core/floorAlign';
import { buildCheck } from '../src/core/buildCheck';
import type { BuildingModel, Floor, Room, Stair, Vec2, Wall } from '../src/core/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
/** 長方形の外周壁＋間仕切り（縦 xs・横 ys）の階 */
function box(level: number, x0: number, y0: number, x1: number, y1: number, o: { xs?: number[]; ys?: number[]; stairs?: Stair[]; rooms?: Room[] } = {}): Floor {
  const mk = (id: string, ax: number, ay: number, bx: number, by: number, exterior = true): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior });
  const walls = [
    mk(`F${level}-n`, x0, y0, x1, y0),
    mk(`F${level}-e`, x1, y0, x1, y1),
    mk(`F${level}-s`, x1, y1, x0, y1),
    mk(`F${level}-w`, x0, y1, x0, y0),
    ...(o.xs ?? []).map((x, i) => mk(`F${level}-px${i}`, x, y0, x, y1, false)),
    ...(o.ys ?? []).map((y, i) => mk(`F${level}-py${i}`, x0, y, x1, y, false)),
  ];
  return { level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls, openings: [], rooms: o.rooms ?? [], stairs: o.stairs ?? [], outline: [rect(x0, y0, x1, y1)] } as Floor;
}
const stair = (id: string, x0: number, y0: number, x1: number, y1: number, goesUp: boolean): Stair => ({ id, minX: x0, minY: y0, maxX: x1, maxY: y1, kind: 'u', entry: 's', goesUp });
const side = (floor: Floor, o: Partial<AlignSide> = {}): AlignSide => ({ floor, ...o });

/**
 * 1 階 9,100 × 7,280（間仕切り x=3,640・5,460、y=3,640・5,460）。2 階 5,460 × 5,460 は、設計では西へ 910 はね出して x −910〜4,550・y 910〜6,370 に載る。
 * 2 階の外壁と間仕切り（x=3,640・y=3,640）は、北西の角に寄せた位置（x 0〜5,460・y 0〜5,460）だと 1 階の壁にそっくり重なる
 */
const LOWER = () => box(1, 0, 0, 9100, 7280, { xs: [3640, 5460], ys: [3640, 5460], stairs: [stair('F1-S1', 1820, 2730, 3640, 4550, true)] });
/** at = 2 階の外形の左上 */
const UPPER = (at: Vec2) =>
  box(2, at.x, at.y, at.x + 5460, at.y + 5460, { xs: [at.x + 3640], ys: [at.y + 3640], stairs: [stair('F2-S1', at.x + 2730, at.y + 1820, at.x + 4550, at.y + 3640, false)] });
const TRUE_AT = { x: -910, y: 910 };
/** 建築面積: 1 階 9.1 × 7.28 ＋ はね出し 0.91 × 5.46 */
const BUILD = 66.248 + 4.9686;
/** 用紙の上: 1 階は (1000, 1000) から、2 階はその右に、通りをそろえて（設計の位置なら 1 階の上端より 910 下）置いてある */
const sheetOf = (f: Floor, pageX: number, pageY: number) => {
  const b = f.outline[0];
  const w = b[1].x - b[0].x;
  const h = b[2].y - b[0].y;
  return { page: 0, bbox: { minX: pageX, minY: pageY, maxX: pageX + w, maxY: pageY + h }, shift: { x: b[0].x - pageX, y: b[0].y - pageY } };
};

describe('上下階の重ね位置を根拠の数で確かめる（judgeFloorAlign）', () => {
  it('壁がそっくり重なる別の位置に載っていても、用紙の並び・建築面積・階段がそろう位置へ動かす', () => {
    const lower = LOWER();
    const upper = UPPER({ x: 0, y: 0 });
    // 壁の重なりだけなら、今の位置（北西の角に寄せた位置）のほうが良い
    expect(wallFitRatio(lower, upper)).toBeGreaterThan(wallFitRatio(lower, upper, TRUE_AT));
    const v = judgeFloorAlign(side(lower, { sheet: sheetOf(lower, 1000, 1000) }), side(upper, { sheet: sheetOf(upper, 15000, 1910) }), { buildArea: BUILD });
    expect(v.move).toEqual(TRUE_AT);
    expect(v.best.yes).toEqual(expect.arrayContaining(['sheet', 'area', 'stairs', 'arrive']));
    expect(v.current.yes).toContain('walls');
    expect(v.uncertain).toBe(false);
  });

  it('図のまわりの通り芯の記号が 3 本ずつ同じずれでそろえば、その位置へ動かす。2 本や、ばらばらのずれでは動かさない', () => {
    const lower = LOWER();
    const upper = UPPER({ x: 0, y: 0 });
    const marks = (xs: number[], ys: number[], d: Vec2) => [...xs.map((x, i) => ({ str: `X${i + 1}`, x: x + d.x, y: -3000 })), ...ys.map((y, i) => ({ str: `Y${i + 1}`, x: -3000, y: y + d.y }))];
    const go = (xs: number[], ys: number[], d: Vec2) =>
      judgeFloorAlign(side(lower, { around: marks(xs, ys, { x: 0, y: 0 }) }), side(upper, { around: marks(xs, ys, d) }), {});
    // 上の階の図は、正しい位置から TRUE_AT の逆だけずれている
    const back = { x: -TRUE_AT.x, y: -TRUE_AT.y };
    const v = go([0, 3640, 9100], [0, 3640, 7280], back);
    expect(v.move).toEqual(TRUE_AT);
    expect(v.best.yes).toContain('gridline');
    expect(go([0, 3640, 9100], [0, 3640, 7280], { x: 0, y: 0 }).move).toBeNull();
    const same = judgeFloorAlign(side(lower), side(upper), {});
    const twice = [...marks([0, 3640, 9100], [0, 3640, 7280], back), ...marks([0, 3640, 9100], [0, 3640, 7280], { x: 20000, y: 20000 })];
    expect(judgeFloorAlign(side(lower, { around: marks([0, 3640, 9100], [0, 3640, 7280], { x: 0, y: 0 }) }), side(upper, { around: twice }), {}).move).toEqual(same.move);
  });

  it('合っている位置は動かさない（ほかの候補を要確認にも出さない）', () => {
    const lower = LOWER();
    const upper = UPPER(TRUE_AT);
    const v = judgeFloorAlign(side(lower, { sheet: sheetOf(lower, 1000, 1000) }), side(upper, { sheet: sheetOf(upper, 15000, 1910) }), { buildArea: BUILD });
    expect(v.move).toBeNull();
    expect(v.uncertain).toBe(false);
    expect(v.current.yes).toEqual(expect.arrayContaining(['sheet', 'area', 'stairs', 'arrive']));
    expect(v.rivals).toEqual([]);
  });

  it('壁の乗りは core/floorAlign の wallFitRatio と同じ数え方', () => {
    const lower = LOWER();
    const upper = UPPER({ x: 0, y: 0 });
    const v = judgeFloorAlign(side(lower), side(upper));
    expect(v.current.fit).toBeCloseTo(wallFitRatio(lower, upper), 6);
  });

  it('根拠が 1 つ多いだけの候補へは動かさず、決めきれないと返す（階段が読めていない・図は別の用紙）', () => {
    const lower = { ...LOWER(), stairs: [] };
    const upper = { ...UPPER({ x: 0, y: 0 }), stairs: [], rooms: [{ id: 'V', name: '吹抜', type: 'void', polygon: rect(3640, 3640, 5460, 5460), area: 3.3, labelPos: { x: 4550, y: 4550 } } as Room] };
    // 今の位置: 壁の重なり・吹抜の下の部屋。設計の位置: 建築面積・吹抜の下の部屋（吹抜は 1 階の中）
    const v = judgeFloorAlign(side(lower), side(upper), { buildArea: BUILD });
    expect(v.move).toBeNull();
    expect(v.uncertain).toBe(true);
    expect(v.current.yes).toContain('walls');
    expect(v.rivals.length).toBeGreaterThan(0);
    expect(v.rivals.some((c) => c.yes.includes('area'))).toBe(true);
  });

  it('下の階の昇り階段が上の階の外壁をまたぐ位置は成り立たない（3 階建ての 2 階 → 3 階）', () => {
    // 2 階 10,920 × 12,740。階段室は南西（x 910〜2,730・y 10,010〜12,740）。3 階 10,920 × 11,830 は、設計では北を 910 下げて y 910〜12,740 に載る。
    // 北の外壁をそろえた位置（y 0〜11,830）だと、2 階の階段の南の 910 が 3 階の外へ出る。3 階の図の階段は切れ端しか読めていない
    const lower = box(2, 0, 0, 10920, 12740, { xs: [4095, 7735], ys: [8190], stairs: [stair('F2-S1', 910, 10010, 2730, 12740, true)] });
    const upper = box(3, 0, 0, 10920, 11830, { xs: [4095, 7735], ys: [8190], stairs: [stair('F3-S1', 910, 10010, 1820, 10920, false)] });
    const texts = (y: number) => [{ str: '階段', x: 1820, y }];
    const v = judgeFloorAlign(side(lower, { texts: texts(11375) }), side(upper, { texts: texts(10465) }), { buildArea: 139.12 });
    expect(v.current.no).toContain('arrive');
    expect(v.move).toEqual({ x: 0, y: 910 });
    expect(v.best.yes).toEqual(expect.arrayContaining(['stairs', 'arrive', 'labels']));
  });

  it('上の階の図に塗ってある下の階の屋根の枠が、下の階の外形に重なる位置を根拠に数える', () => {
    const lower = LOWER();
    const upper = UPPER({ x: 1820, y: 910 });
    // 2 階の図: 2 階のまわりに 1 階の屋根（外壁の外面まで = 芯から 60 外）を 2 枚の塗りで描いてある。図は 2 階ごと右へ 910 ずれて載っている
    const fills = [rect(-60 + 910, -60, 2730, 7340), rect(2730, 6370, 9160 + 910, 7340)];
    const moved = { ...upper, walls: upper.walls.map((w) => ({ ...w, a: { x: w.a.x + 910, y: w.a.y }, b: { x: w.b.x + 910, y: w.b.y } })), outline: [rect(2730, 910, 8190, 6370)], stairs: [] };
    const v = judgeFloorAlign(side({ ...lower, stairs: [] }), side(moved, { fills }));
    expect(v.current.yes).not.toContain('roof');
    expect(v.rivals.some((c) => c.d.x === -910 && c.d.y === 0 && c.yes.includes('roof'))).toBe(true);
  });

  it('通り芯の記号（X・Y が 2 つずつ以上）が上下の図でそろう位置を根拠に数える', () => {
    const lower = LOWER();
    const upper = UPPER({ x: 0, y: 0 });
    const marks = (ox: number, oy: number) => [
      { str: 'X1', x: ox, y: oy - 1500 },
      { str: 'X2', x: ox + 3640, y: oy - 1500 },
      { str: 'Y1', x: ox - 1500, y: oy },
      { str: 'Y2', x: ox - 1500, y: oy + 3640 },
    ];
    // 1 階の X1・Y1 は外形の左上、2 階の図の X1・Y1 は 2 階の外形から右へ 910・上へ 910 の所 = 2 階は左へ 910・下へ 910 が正しい
    const v = judgeFloorAlign(side(lower, { texts: marks(0, 0) }), side(upper, { texts: marks(910, -910) }));
    const hit = [v.current, ...v.rivals].filter((c) => c.yes.includes('gridline'));
    expect(hit.length).toBeGreaterThan(0);
    expect(hit.every((c) => c.d.x === -910 && c.d.y === 910)).toBe(true);
  });

  it('面積表の無い図面は、上の階のはみ出しの少なさを根拠に数える（面積表があれば数えない）', () => {
    const lower = { ...LOWER(), stairs: [] };
    const upper = { ...UPPER({ x: 0, y: 0 }), stairs: [] };
    expect(judgeFloorAlign(side(lower), side(upper)).current.yes).toContain('overhang');
    expect(judgeFloorAlign(side(lower), side(upper), { buildArea: BUILD }).available).not.toContain('overhang');
  });
});

describe('動かす決め手の条件（根拠の差・候補が 1 つに決まる・成り立たない点が無い）', () => {
  // 面積表の値をどの位置でも合わない大きさにして、建築面積・はみ出しを根拠から外す（文字・通り芯・用紙だけで比べる）
  const NO_AREA = 500;
  const at = (x: number, y: number, str: string) => ({ str, x, y });
  const marks = (ox: number, oy: number) => [at(ox, oy - 1500, 'X1'), at(ox + 3640, oy - 1500, 'X2'), at(ox - 1500, oy, 'Y1'), at(ox - 1500, oy + 3640, 'Y2')];

  it('今の位置より根拠が 1 つ多いだけの候補へは動かさない（2 つ以上多いときだけ）', () => {
    const lower = { ...LOWER(), stairs: [] };
    const upper = { ...UPPER({ x: 0, y: 0 }), stairs: [] };
    // 左へ 910・下へ 910 の位置で、EV の文字と通り芯がそろう（2 つ）。今の位置は壁の重なり（1 つ）
    const v = judgeFloorAlign(side(lower, { texts: [at(2000, 2000, 'EV'), ...marks(0, 0)] }), side(upper, { texts: [at(2910, 1090, 'EV'), ...marks(910, -910)] }), { buildArea: NO_AREA });
    const t = v.rivals.find((c) => c.d.x === -910 && c.d.y === 910);
    expect(t?.yes).toEqual(expect.arrayContaining(['labels', 'gridline']));
    expect(t!.net - v.current.net).toBe(1);
    expect(v.move).toBeNull();
    expect(v.uncertain).toBe(true);
  });

  it('今の位置で上下階の階段が重なっているとき、階段の重ならない位置は、根拠の数が同じだけでは「決めきれない」の相手にしない', () => {
    const lower = LOWER();
    const upper = UPPER(TRUE_AT);
    const judge = () => judgeFloorAlign(side(lower, { texts: [at(2000, 2000, 'EV')] }), side(upper, { texts: [at(2910, 2000, 'EV')] }), { buildArea: NO_AREA });
    const v = judge();
    expect(v.current.yes).toContain('stairs');
    expect(v.uncertain).toBe(false);
    expect(v.move).toBeNull();
    // 切り替えを入れると、文字だけがそろう位置（階段は重ならない）が同じ数の相手になり、要確認になる
    (globalThis as { __NO_ALIGN_STAIR_ANCHOR?: boolean }).__NO_ALIGN_STAIR_ANCHOR = true;
    try {
      const w = judge();
      const t = w.rivals.find((c) => c.d.x === -910 && c.d.y === 0);
      expect(t && !t.yes.includes('stairs')).toBe(true);
      expect(t!.net).toBe(w.current.net);
      expect(w.uncertain).toBe(true);
    } finally {
      delete (globalThis as { __NO_ALIGN_STAIR_ANCHOR?: boolean }).__NO_ALIGN_STAIR_ANCHOR;
    }
  });

  it('根拠のいちばん多い候補が離れた所に 2 つあるときは動かさない', () => {
    const lower = { ...LOWER(), stairs: [] };
    const upper = { ...UPPER({ x: 0, y: 0 }), stairs: [] };
    // 左へ 910・下へ 910 と、右へ 4,550・下へ 910: どちらも 1 階から 910 × 5,460 はみ出し（建築面積が合う）、用紙の通り（y）がそろい、文字（EV と PS）がそろう
    const build = 66.248 + 4.9686;
    const v = judgeFloorAlign(
      side(lower, { texts: [at(2000, 2000, 'EV'), at(7000, 2000, 'PS')], sheet: sheetOf(lower, 1000, 1000) }),
      side(upper, { texts: [at(2910, 1090, 'EV'), at(2450, 1090, 'PS')], sheet: sheetOf(upper, 15000, 1910) }),
      { buildArea: build },
    );
    const a = v.rivals.find((c) => c.d.x === -910 && c.d.y === 910);
    const b = v.rivals.find((c) => c.d.x === 4550 && c.d.y === 910);
    expect(a && b).toBeTruthy();
    expect(a!.net).toBe(b!.net);
    expect(a!.net - v.current.net).toBeGreaterThanOrEqual(2);
    expect(v.move).toBeNull();
    expect(v.uncertain).toBe(true);
  });

  it('成り立たない点（昇り階段が上の階の外に出る）のある候補へは、根拠が多くても動かさない', () => {
    // 1 階の昇り階段は南東の角。2 階を今の位置・左へ 910・下へ 910 のどちらに置いても、階段の上に 2 階の床が無い
    const lower = { ...LOWER(), stairs: [stair('F1-S1', 7280, 5460, 9100, 7280, true)] };
    const upper = { ...UPPER({ x: 0, y: 0 }), stairs: [] };
    const build = 66.248 + 4.9686;
    const v = judgeFloorAlign(
      side(lower, { texts: [at(2000, 2000, 'EV'), ...marks(0, 0)], sheet: sheetOf(lower, 1000, 1000) }),
      side(upper, { texts: [at(2910, 1090, 'EV'), ...marks(910, -910)], sheet: sheetOf(upper, 15000, 1910) }),
      { buildArea: build },
    );
    // いちばん根拠の多い候補（用紙・建築面積・文字・通り芯）は 1 つに決まり、今の位置より 2 つ以上多いが、階段が成り立たない
    expect(v.best.d).toEqual({ x: -910, y: 910 });
    expect(v.best.no).toContain('arrive');
    expect(v.best.net - v.current.net).toBeGreaterThanOrEqual(2);
    expect(v.move).toBeNull();
  });

  it('吹抜の真下に下の階の部屋がある位置を根拠に数える', () => {
    const lower = { ...LOWER(), stairs: [] };
    // 2 階は西へ 910 はね出して載っている。吹抜はそのはね出しの所（今の位置だと真下に 1 階が無い）
    const upper = { ...UPPER(TRUE_AT), stairs: [], rooms: [{ id: 'V', name: '吹抜', type: 'void', polygon: rect(-910, 2730, 0, 4550), area: 1.6, labelPos: { x: -455, y: 3640 } } as Room] };
    const v = judgeFloorAlign(side(lower), side(upper), { buildArea: NO_AREA });
    expect(v.current.yes).not.toContain('void');
    expect(v.available).toContain('void');
  });

  it('地下の階に 1 階を重ねる位置は見ない（地下は斜めの壁も含めた壁の重なりで決めている）', () => {
    const lower = { ...LOWER(), level: 0, stairs: [] };
    const upper = { ...UPPER({ x: 0, y: 0 }), level: 1, stairs: [], rooms: [{ id: 'V', name: '吹抜', type: 'void', polygon: rect(3640, 3640, 5460, 5460), area: 3.3, labelPos: { x: 4550, y: 4550 } } as Room] };
    const v = judgeFloorAlign(side(lower), side(upper), { buildArea: BUILD });
    expect(v.move).toBeNull();
    expect(v.uncertain).toBe(false);
    expect(v.available).toEqual([]);
  });
});

describe('重ね位置が決めきれない階は、建築の検証で重大として知らせる', () => {
  const model = (f2At: Vec2): BuildingModel =>
    ({
      name: 't',
      northAngleDeg: 0,
      floors: [box(1, 0, 0, 9100, 7280), box(2, f2At.x, f2At.y, f2At.x + 5460, f2At.y + 5460)],
      report: { floorAlign: [{ level: 2, status: 'uncertain', dx: 0, dy: 0, evidence: ['walls'], rel: { x: 0, y: 0 }, rivals: [{ dx: -910, dy: 910, evidence: ['area', 'void'] }] }] },
    }) as unknown as BuildingModel;

  it('決めきれなかった階に 1 件（どちらの位置にどの根拠が合うかを書く）', () => {
    const is = buildCheck(model({ x: 0, y: 0 })).filter((i) => i.kind === 'floor-align-uncertain');
    expect(is).toHaveLength(1);
    expect(is[0].severity).toBe('critical');
    expect(is[0].level).toBe(2);
    expect(is[0].reason).toContain('壁の重なり');
    expect(is[0].reason).toContain('面積表の建築面積');
  });

  it('そのあと人が階を動かしていたら出さない', () => {
    expect(buildCheck(model({ x: -910, y: 910 })).some((i) => i.kind === 'floor-align-uncertain')).toBe(false);
  });
});

describe('stairMustMeet: 上下の階段がつながらない位置は成り立たない', () => {
  const G = globalThis as { __READ?: Record<string, boolean> };
  /** 1 階はかね折れの昇り始め（切断線まで）、2 階は同じ階段の直の列。2 階は at に置かれている（設計の位置は x=0） */
  const make = (x: number, more: Stair[] = []) => {
    const lower = box(1, 0, 0, 16380, 10920, { xs: [4095], stairs: [{ ...stair('F1-S1', 9100, 0, 10920, 1820, true), kind: 'l' }, ...more] });
    const upper = box(2, x, 0, x + 10920, 7280, { stairs: [{ ...stair('F2-S1', x + 10010, 0, x + 10920, 3640, false), kind: 'straight' }] });
    return [side(lower, { sheet: sheetOf(lower, 1000, 1000) }), side(upper, { sheet: sheetOf(upper, 20000, 1000) })] as const;
  };
  it('階段が離れた今の位置から、曲がりの角がそろう位置へ動かす', () => {
    const [l, u] = make(5460);
    expect(judgeFloorAlign(l, u).move).toBeNull();
    G.__READ = { stairMustMeet: true };
    try {
      const v = judgeFloorAlign(l, u);
      expect(v.current.no).toContain('stairs');
      expect(v.move).toEqual({ x: -5460, y: 0 });
    } finally { delete G.__READ; }
  });
  it('合っている位置は動かさない。階段が 2 つある家では使わない', () => {
    G.__READ = { stairMustMeet: true };
    try {
      expect(judgeFloorAlign(...make(0)).move).toBeNull();
      expect(judgeFloorAlign(...make(5460, [stair('F1-S2', 1000, 5000, 1900, 8000, true)])).current.no).not.toContain('stairs');
    } finally { delete G.__READ; }
  });
});
