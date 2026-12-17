// 成り立たない所を自動で直す仕組み（docs/specs/auto-repair/spec.md）: 共通の土台と、図面の読み込みのタイミングの直し
import { afterEach, describe, expect, it } from 'vitest';
import { buildCheck } from '../src/core/buildCheck';
import { REPAIR_MAX_ROUNDS } from '../src/core/repair';
import { recordRepair, repairLeftOf, repairLine, repairSummary, repairsOf, restoreModel, setRepairLeft, snapshotModel, undoRepair } from '../src/core/repairLog';
import { runRepairLoop, type RepairProposal } from '../src/core/repairLoop';
import { undoAutoFix } from '../src/core/autoFix';
import { repairPlan } from '../src/parser/planRepair';
import type { BuildingModel, Floor, Opening, Room, Stair, Wall } from '../src/core/types';

const wall = (id: string, ax: number, ay: number, bx: number, by: number, o: Partial<Wall> = {}): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 130, exterior: false, ...o }) as Wall;
const opening = (id: string, wallId: string, t0: number, t1: number, o: Partial<Opening> = {}): Opening => ({ id, wallId, kind: 'door', t0, t1, sill: 0, height: 2000, ...o }) as Opening;
const room = (id: string, name: string, x0: number, y0: number, x1: number, y1: number, type = 'bedroom'): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } }) as Room;
const stair = (id: string, x: number, y: number, w: number, d: number, o: Partial<Stair> = {}): Stair => ({ id, minX: x, minY: y, maxX: x + w, maxY: y + d, kind: 'straight', entry: 's', goesUp: true, ...o }) as Stair;
const floor = (level: number, o: Partial<Floor> = {}): Floor => ({ level, elevation: 500 + (level - 1) * 2900, height: 2900, ceilingHeight: 2400, walls: [], openings: [], rooms: [], stairs: [], outline: [], ...o }) as Floor;
const model = (...floors: Floor[]): BuildingModel => ({ name: 't', floors, northAngleDeg: 0, report: { warnings: [] } }) as unknown as BuildingModel;
const json = (v: unknown) => JSON.stringify(v);
const op = (m: BuildingModel, id: string) => m.floors.flatMap((f) => f.openings).find((o) => o.id === id);
const kinds = (m: BuildingModel) => buildCheck(m).map((i) => i.kind);

afterEach(() => {
  delete (globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX;
});

describe('直す→確かめる→悪くならないときだけ採る（共通の土台）', () => {
  const base = () => model(floor(1, { walls: [wall('W1', 0, 0, 3640, 0)], openings: [opening('O1', 'W1', 1000, 1780)] }));
  const widen = (id: string, by: number): RepairProposal => ({
    id,
    kind: 'test',
    level: 1,
    targetId: 'O1',
    label: '戸を広げた',
    evidence: ['テスト'],
    before: 'a',
    after: 'b',
    apply: (m) => {
      op(m, 'O1')!.t1 += by;
    },
    solved: () => true,
  });
  const width = (m: BuildingModel) => op(m, 'O1')!.t1 - op(m, 'O1')!.t0;

  it('悪くなる直しは採らず、跡を残さず元に戻して、理由つきで「直さなかった所」に出す', () => {
    const m = base();
    const before = json(m.floors);
    const r = runRepairLoop(m, 'plan', { propose: (_m, round) => ({ proposals: round === 0 ? [widen('x', 500)] : [], left: [] }), measure: width, worse: (a, b) => (b > a ? `幅 ${a}→${b}` : null) });
    expect(r.done).toHaveLength(0);
    expect(json(m.floors)).toBe(before);
    expect(m.report.autoFixes ?? []).toHaveLength(0);
    expect(r.left).toHaveLength(1);
    expect(r.left[0].reason).toContain('悪くなります');
    expect(repairLeftOf(m)[0].stage).toBe('plan');
  });

  it('直しても同じ点検で問題が消えないものは採らない', () => {
    const m = base();
    const before = json(m.floors);
    const r = runRepairLoop(m, 'plan', { propose: () => ({ proposals: [{ ...widen('x', 10), solved: () => false }], left: [] }), measure: () => 0, worse: () => null });
    expect(r.done).toHaveLength(0);
    expect(json(m.floors)).toBe(before);
    expect(r.left[0].reason).toContain('消えません');
  });

  it(`繰り返しは ${REPAIR_MAX_ROUNDS} 回で止まる（直すたびに次の問題が出ても）`, () => {
    const m = base();
    let calls = 0;
    const r = runRepairLoop(m, 'plan', {
      propose: (_m, round) => {
        calls++;
        return { proposals: [widen(`round-${round}`, 10)], left: [] };
      },
      measure: () => 0,
      worse: () => null,
    });
    expect(r.rounds).toBe(REPAIR_MAX_ROUNDS);
    expect(r.done).toHaveLength(REPAIR_MAX_ROUNDS);
    expect(calls).toBeLessThanOrEqual(REPAIR_MAX_ROUNDS + 1);
    // 上限で残った案は「直さなかった所」に出る
    expect(r.left.some((l) => l.reason.includes('繰り返しても'))).toBe(true);
  });

  it('同じ直しが行き来するとき（直したのにまた同じ案が出る）は、2 度は直さない', () => {
    const m = base();
    const r = runRepairLoop(m, 'plan', { propose: () => ({ proposals: [widen('same', 10)], left: [] }), measure: () => 0, worse: () => null });
    expect(r.done).toHaveLength(1);
    expect(width(m)).toBe(790);
  });

  it('取り消した直しは、同じモデルでは直し直さない。__NO_AUTOFIX で全部止まる', () => {
    const m = base();
    const opts = { propose: (mm: BuildingModel) => ({ proposals: width(mm) < 800 ? [widen('w', 100)] : [], left: [] }), measure: () => 0, worse: () => null };
    const r = runRepairLoop(m, 'plan', opts);
    expect(r.done).toHaveLength(1);
    expect(undoRepair(m, r.done[0].id)).toBe(true);
    expect(width(m)).toBe(780);
    expect(runRepairLoop(m, 'plan', opts).done).toHaveLength(0);
    expect(width(m)).toBe(780);
    const m2 = base();
    (globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX = true;
    expect(runRepairLoop(m2, 'plan', opts)).toEqual({ done: [], left: [], rounds: 0 });
    expect(width(m2)).toBe(780);
  });

  it('立面・パースの担当の入口: 写しを取って直し、記録すると 1 件ずつ取り消せる（足した壁・モデル直下の値も戻る）', () => {
    const m = base();
    const before = json({ ...m, report: null });
    const snap = snapshotModel(m);
    m.floors[0].walls.push(wall('W9', 0, 0, 0, 3640, { exterior: true }));
    m.floors[0].height = 3000;
    (m as unknown as { roofPatches: unknown[] }).roofPatches = [{ id: 'p1' }];
    const fx = recordRepair(m, { id: 'el-gap-1', stage: 'elevation', kind: 'wall-gap', level: 1, label: '外壁の抜けに壁を足した', evidence: ['外形の線'], before: '抜け', after: '壁' }, snap);
    // モデルを変えない直し（パース）は記録だけ
    recordRepair(m, { id: 'ps-cam-1', stage: 'perspective', kind: 'shot-camera', label: 'カメラを部屋の中へ', evidence: ['壁の中'], before: '壁の中', after: '部屋の中' });
    expect(repairsOf(m).map((f) => f.stage)).toEqual(['elevation', 'perspective']);
    expect(repairLine(fx)).toContain('【立面・3D】');
    expect(repairSummary(repairsOf(m))).toContain('立面・3D 1 か所・パース 1 か所');
    expect(undoRepair(m, 'ps-cam-1')).toBe(true);
    expect(undoRepair(m, fx.id)).toBe(true);
    expect(json({ ...m, report: null })).toBe(before);
    expect(undoRepair(m, fx.id)).toBe(false);
    // 採らない直しは、写しへ跡を残さず戻す
    const snap2 = snapshotModel(m);
    m.floors[0].walls = [];
    (m as unknown as { roofPatches: unknown[] }).roofPatches = [1];
    restoreModel(m, snap2);
    expect(json({ ...m, report: null })).toBe(before);
    setRepairLeft(m, 'elevation', [{ stage: 'elevation', kind: 'roof-hole', label: '屋根の穴', reason: '範囲が決まらない' }]);
    setRepairLeft(m, 'plan', []);
    expect(repairLeftOf(m)).toHaveLength(1);
  });

  it('以前の保存データ（階段の直し。変更前の階段だけを持つ形）も読めて取り消せる', () => {
    const m = model(floor(1, { stairs: [stair('S1', 0, 0, 1820, 1820, { kind: 'u' })] }));
    m.report.autoFixes = [{ id: 'af-1|S1', kind: 'stair', level: 1, targetId: 'S1', label: '1階の階段', evidence: ['半間'], before: '直階段', after: '折り返し階段', undo: [{ level: 1, stairs: [stair('S1', 0, 0, 910, 1100)] }] }];
    expect(repairsOf(m)[0].stage).toBe('plan');
    expect(undoAutoFix(m, 'af-1|S1')).toBe(true);
    expect(m.floors[0].stairs[0]).toMatchObject({ kind: 'straight', maxX: 910 });
    expect(m.report.autoFixes[0].undone).toBe(true);
  });
});

describe('図面の読み込みのタイミングの直し（repairPlan）', () => {
  it('正しいモデルは何も変わらない（記録も残らない）', () => {
    const f1 = floor(1, { walls: [wall('W1', 0, 0, 3640, 0), wall('W2', 0, 0, 0, 3640)], openings: [opening('O1', 'W1', 1000, 1780, { swingSide: 1 }), opening('O2', 'W2', 1000, 2690, { kind: 'window', sill: 900, height: 1100 })], stairs: [stair('S1', 5000, 0, 910, 3185, { steps: 14 })] });
    const f2 = floor(2, { stairs: [stair('S2', 5000, 0, 910, 3185, { goesUp: false })] });
    const m = model(f1, f2);
    const before = json(m.floors);
    const r = repairPlan(m);
    expect(r.done).toHaveLength(0);
    expect(r.left).toHaveLength(0);
    expect(json(m.floors)).toBe(before);
    expect(m.report.autoFixes).toBeUndefined();
    expect(m.report.repairLeft).toBeUndefined();
  });

  it('壁の端からはみ出した戸を、幅を変えずに壁の中へ寄せる。取り消せて、取り消したあとは直し直さない', () => {
    const m = model(floor(1, { walls: [wall('W1', 0, 0, 3640, 0)], openings: [opening('O1', 'W1', 3000, 4200)] }));
    expect(kinds(m)).toContain('opening-outside-wall');
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind)).toEqual(['opening-outside-wall']);
    expect(op(m, 'O1')).toMatchObject({ t0: 2440, t1: 3640 });
    expect(kinds(m)).not.toContain('opening-outside-wall');
    const fx = m.report.autoFixes![0];
    expect(fx).toMatchObject({ stage: 'plan', level: 1, targetId: 'O1' });
    expect(fx.evidence.length).toBeGreaterThan(0);
    expect(fx.before).not.toBe(fx.after);
    expect(undoAutoFix(m, fx.id)).toBe(true);
    expect(op(m, 'O1')).toMatchObject({ t0: 3000, t1: 4200 });
    expect(repairPlan(m).done).toHaveLength(0);
    expect(op(m, 'O1')).toMatchObject({ t0: 3000, t1: 4200 });
  });

  it('寄せた先に同じ壁の別の建具があるときは寄せない（どちらも消さず、理由つきで残す）', () => {
    const m = model(floor(1, { walls: [wall('W1', 0, 0, 3640, 0, { exterior: true })], openings: [opening('O1', 'W1', 3000, 4200, { kind: 'window', sill: 900, height: 1100 }), opening('O2', 'W1', 1600, 2900, { kind: 'window', sill: 900, height: 1100 })] }));
    const before = json(m.floors);
    const r = repairPlan(m);
    expect(r.done).toHaveLength(0);
    expect(json(m.floors)).toBe(before);
    expect(r.left.some((l) => l.kind === 'opening-outside-wall' && l.reason.length > 0)).toBe(true);
  });

  it('半分以上が壁の外にある建具は、同じ線の上のその位置の壁へ載せ替える。載せ替える壁が無ければ直さない', () => {
    const m = model(floor(1, { walls: [wall('W1', 0, 0, 2000, 0), wall('W2', 6000, 0, 2000, 0)], openings: [opening('O1', 'W1', 2500, 3300, { hingeAtStart: true, swingSide: 1 })] }));
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind)).toEqual(['opening-rehome']);
    // W2 は逆向き（6000 → 2000）なので、位置は同じまま、丁番と開く側が入れ替わる
    expect(op(m, 'O1')).toMatchObject({ wallId: 'W2', t0: 2700, t1: 3500, hingeAtStart: false, swingSide: -1 });
    const m2 = model(floor(1, { walls: [wall('W1', 0, 0, 2000, 0)], openings: [opening('O1', 'W1', 2500, 3300)] }));
    const r2 = repairPlan(m2);
    expect(r2.done).toHaveLength(0);
    expect(op(m2, 'O1')).toMatchObject({ t0: 2500, t1: 3300 });
    expect(r2.left.find((l) => l.kind === 'opening-outside-wall')?.reason).toContain('決められません');
  });

  it('床より下・上の階の床を越える窓の高さを納める。立面図から読んだ高さの窓は直さず理由を残す', () => {
    const m = model(
      floor(1, {
        walls: [wall('W1', 0, 0, 9000, 0, { exterior: true })],
        openings: [opening('A', 'W1', 500, 1500, { kind: 'window', sill: -200, height: 1000 }), opening('B', 'W1', 2000, 3000, { kind: 'window', sill: 2000, height: 1200 }), opening('C', 'W1', 4000, 5000, { kind: 'window', sill: 2300, height: 900 }), opening('D', 'W1', 6000, 7000, { kind: 'window', sill: 2000, height: 1200, heightFrom: 'elevation' })],
      }),
    );
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind).sort()).toEqual(['opening-above-story', 'opening-above-story', 'opening-below-floor']);
    expect(op(m, 'A')).toMatchObject({ sill: 0, height: 1000 });
    expect(op(m, 'B')).toMatchObject({ sill: 2000, height: 400 });
    // 腰高のままだと高さが 300 に満たない窓は、大きさを保って下げる
    expect(op(m, 'C')).toMatchObject({ sill: 1500, height: 900 });
    expect(op(m, 'D')).toMatchObject({ sill: 2000, height: 1200 });
    expect(r.left.find((l) => l.targetId === 'D')?.reason).toContain('立面図');
    expect(kinds(m).filter((k) => k === 'opening-above-story')).toHaveLength(1);
  });

  it('同じ建具を 2 回読んだ重なり・常識で補った建具との重なりは片方を消す。一部だけの重なりは直さない', () => {
    const m = model(
      floor(1, {
        walls: [wall('W1', 0, 0, 12000, 0)],
        openings: [
          opening('A', 'W1', 500, 1300, { confidence: 0.85 }),
          opening('A2', 'W1', 520, 1300, { confidence: 0.7 }),
          opening('B', 'W1', 3000, 4690, { kind: 'window', sill: 900, height: 1100, confidence: 0.85 }),
          opening('B-A1', 'W1', 3500, 4280, { confidence: 0.5 }),
          opening('C', 'W1', 7000, 7800),
          opening('C2', 'W1', 7500, 8300),
        ],
      }),
    );
    const r = repairPlan(m);
    expect(r.done.map((f) => f.targetId).sort()).toEqual(['A2', 'B-A1']);
    expect(m.floors[0].openings.map((o) => o.id)).toEqual(['A', 'B', 'C', 'C2']);
    expect(r.left.find((l) => l.kind === 'opening-duplicate')?.reason).toContain('決められません');
    // 1 件ずつ取り消せる（もう片方の直しはそのまま）
    const fx = r.done.find((f) => f.targetId === 'A2')!;
    expect(undoAutoFix(m, fx.id)).toBe(true);
    expect(m.floors[0].openings.map((o) => o.id)).toEqual(['A', 'A2', 'B', 'C', 'C2']);
    expect(op(m, 'A2')).toMatchObject({ t0: 520, confidence: 0.7 });
  });

  it('端が突き当たる壁の中に入り込んだ窓は壁の面まで詰める。まん中に壁が突き当たるものは直さない', () => {
    const m = model(
      floor(1, {
        walls: [wall('W1', 0, 0, 9000, 0, { exterior: true }), wall('P1', 2600, 0, 2600, 3000), wall('P2', 6000, 0, 6000, 3000)],
        openings: [opening('A', 'W1', 1000, 2800, { kind: 'window', sill: 900, height: 1100 }), opening('B', 'W1', 5000, 7000, { kind: 'window', sill: 900, height: 1100 })],
      }),
    );
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind)).toEqual(['opening-into-wall']);
    expect(op(m, 'A')).toMatchObject({ t0: 1000, t1: 2535 });
    expect(op(m, 'B')).toMatchObject({ t0: 5000, t1: 7000 });
    expect(r.left.find((l) => l.targetId === 'B')?.reason).toContain('まん中');
    // 戸・引戸は、建具そのものの読み違いのことが多いので詰めない
    const m2 = model(floor(1, { walls: [wall('W1', 0, 0, 9000, 0), wall('P1', 2600, 0, 2600, 3000), wall('X1', 0, 0, 0, 3000), wall('X2', 9000, 0, 9000, 3000)], openings: [opening('A', 'W1', 1000, 2800, { kind: 'sliding' })] }));
    const r2 = repairPlan(m2);
    expect(r2.done).toHaveLength(0);
    expect(op(m2, 'A')).toMatchObject({ t0: 1000, t1: 2800 });
    expect(r2.left.find((l) => l.targetId === 'A')?.reason).toContain('読み違い');
  });

  it('すっぽり重なった二重の壁は 1 枚にする。重なる区間に建具がある壁（袖壁かもしれない）は消さない', () => {
    const m = model(floor(1, { walls: [wall('W1', 0, 0, 5000, 0), wall('W2', 1000, 0, 3000, 0), wall('W3', 0, 3000, 5000, 3000), wall('W4', 0, 3000, 1000, 3000), wall('W5', 0, 0, 0, 3000)], openings: [opening('S', 'W3', 150, 3400, { kind: 'shutter', height: 2300 })] }));
    expect(kinds(m).filter((k) => k === 'walls-overlap')).toHaveLength(2);
    const r = repairPlan(m);
    expect(r.done.map((f) => f.targetId)).toEqual(['W2']);
    expect(m.floors[0].walls.map((w) => w.id)).toEqual(['W1', 'W3', 'W4', 'W5']);
    expect(r.left.find((l) => l.kind === 'wall-duplicate')?.reason).toContain('袖壁');
    expect(undoAutoFix(m, r.done[0].id)).toBe(true);
    expect(m.floors[0].walls.map((w) => w.id)).toEqual(['W1', 'W2', 'W3', 'W4', 'W5']);
  });

  it('階高と上の階の床の食い違いは、立面図の階高と合うときだけ上の階の床を合わせる', () => {
    const mk = () => model(floor(1), floor(2, { elevation: 3600 }), floor(3, { elevation: 6500 }));
    const m = mk();
    m.heights = { source: 'elevation', storyHeights: [2900, 2900, 2900] };
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind)).toEqual(['floor-stack']);
    expect(m.floors.map((f) => f.elevation)).toEqual([500, 3400, 6300]);
    expect(kinds(m)).not.toContain('floor-stack');
    const m2 = mk();
    const r2 = repairPlan(m2);
    expect(r2.done).toHaveLength(0);
    expect(m2.floors[1].elevation).toBe(3600);
    expect(r2.left.find((l) => l.kind === 'floor-stack')?.reason).toContain('立面図');
  });

  it('戸の無い個室には、通路との境の壁に戸を「推定」として置く', () => {
    const walls = [wall('N', 0, 0, 3640, 0, { exterior: true }), wall('N2', 3640, 0, 7280, 0, { exterior: true }), wall('S', 0, 3640, 3640, 3640, { exterior: true }), wall('S2', 3640, 3640, 7280, 3640, { exterior: true }), wall('W', 0, 0, 0, 3640, { exterior: true }), wall('E', 7280, 0, 7280, 3640, { exterior: true }), wall('M', 3640, 0, 3640, 3640)];
    const m = model(floor(1, { walls, rooms: [room('R1', '洋室', 0, 0, 3640, 3640), room('R2', 'ホール', 3640, 0, 7280, 3640, 'hall')], openings: [opening('O1', 'E', 1000, 1900, { kind: 'entrance', height: 2300 }), opening('WN', 'N', 1000, 2690, { kind: 'window', sill: 900, height: 1100 })] }));
    const r = repairPlan(m);
    expect(r.done.map((f) => f.kind)).toEqual(['door-missing']);
    const added = m.floors[0].openings.find((o) => o.wallId === 'M')!;
    expect(added).toMatchObject({ kind: 'door', confidence: 0.5 });
    expect(r.done[0].after).toContain('推定');
    expect(undoAutoFix(m, r.done[0].id)).toBe(true);
    expect(m.floors[0].openings.some((o) => o.wallId === 'M')).toBe(false);
  });
});
