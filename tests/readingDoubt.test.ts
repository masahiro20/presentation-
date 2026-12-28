// 平面図の印（読み取りに自信の無い所）と、読み違いの記録。図面は作り物の 2 部屋の家
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BuildingModel, Floor, Opening, Room } from '../src/core/types';
import { absorbAuto, DOUBT_PREFIX, keepAsRead, keepRebuilt, snapshotRead } from '../src/core/asRead';
import { doubtKeysOf, readingDoubts, todoKeysOf } from '../src/core/readingDoubt';
import { buildRecord, corrections, plainRoomName } from '../src/core/readingRecord';
import type { Todo } from '../src/core/readingTodo';
import { floorPlanSvg } from '../src/drawings/plan';

const room = (id: string, name: string, type: Room['type'], x0: number, y0: number, x1: number, y1: number, more: Partial<Room> = {}): Room =>
  ({ id, name, type, polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], area: ((x1 - x0) * (y1 - y0)) / 1e6, labelPos: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, ...more }) as Room;
const wall = (id: string, ax: number, ay: number, bx: number, by: number, exterior = false) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 120, exterior });
const op = (id: string, wallId: string, kind: Opening['kind'], t0: number, t1: number, more: Partial<Opening> = {}): Opening => ({ id, wallId, kind, t0, t1, sill: 0, height: 2000, ...more }) as Opening;

/** 7280×3640 の平屋。左 LDK・右 洋室、間に引戸、外壁に窓 */
function house(): BuildingModel {
  const f = {
    level: 1,
    elevation: 500,
    ceilingHeight: 2400,
    walls: [wall('n', 0, 0, 7280, 0, true), wall('e', 7280, 0, 7280, 3640, true), wall('s', 0, 3640, 7280, 3640, true), wall('w', 0, 0, 0, 3640, true), wall('m', 3640, 0, 3640, 3640)],
    openings: [op('d1', 'm', 'sliding', 1000, 1800), op('w1', 's', 'window', 500, 2100), op('w2', 's', 'window', 4600, 6200)],
    rooms: [room('r1', 'LDK', 'ldk', 0, 0, 3640, 3640), room('r2', '洋室', 'living', 3640, 0, 7280, 3640)],
    stairs: [],
    outline: [],
    planItems: [{ id: 'pi1', kind: 'kitchen', x: 500, y: 500, rot: 0 }],
  } as unknown as Floor;
  return { floors: [f], northAngleDeg: 0, report: { scaleDenominator: 100, scaleSource: 'dimension', mmPerPt: 35, warnings: [], wallThicknesses: [120] } } as unknown as BuildingModel;
}
const rules = (m: BuildingModel) => readingDoubts(m).map((d) => d.rule);

describe('読み取りに自信の無い所', () => {
  it('はっきり読めた家には印を出さない', () => {
    const m = house();
    keepAsRead(m);
    expect(readingDoubts(m)).toEqual([]);
  });

  it('理由ごとに、その部品の印を出す', () => {
    const at = (fn: (f: Floor) => void) => { const m = house(); fn(m.floors[0]); return rules(m); };
    expect(at((f) => { f.rooms[1].labeledTatami = 5; })).toEqual(['tatami']);
    expect(at((f) => { f.rooms[1].labeledTatami = 7.8; })).toEqual([]);
    expect(at((f) => { f.openings[0].confidence = 0.4; })).toEqual(['guess-opening']);
    expect(at((f) => { f.openings[1].confidence = 0.55; })).toEqual(['weak-window']);
    expect(at((f) => { f.rooms[1].name = '室'; })).toEqual(['no-name']);
    expect(at((f) => { f.rooms[1].type = 'hall'; f.rooms[1].inferred = true; })).toEqual(['guess-name']);
    expect(at((f) => { f.openings[2].t1 = 4600 + 3900; })).toContain('huge-window');
    expect(at((f) => { f.openings.push(op('d2', 's', 'door', 2600, 3400)); })).toEqual(['outside-door']);
    expect(at((f) => { f.walls.push(wall('x', 1800, 600, 1800, 3000)); f.openings.push(op('d2', 'x', 'sliding', 500, 1300)); })).toContain('door-in-room');
    expect(at((f) => { f.rooms.push(room('r3', '廊下', 'hall', 0, 5000, 600, 7000)); })).toEqual(['thin-room']);
  });

  it('同じ物の印は 1 つで、重い理由が先', () => {
    const m = house();
    m.floors[0].rooms[1].labeledTatami = 4;
    m.floors[0].rooms[1].name = '室';
    m.floors[0].openings[0].confidence = 0.3;
    const d = readingDoubts(m);
    expect(d.map((x) => x.rule)).toEqual(['tatami', 'guess-opening']);
    expect(d[0].weight).toBeGreaterThan(d[1].weight);
  });

  it('「合っている」で消え、保存して開き直しても・id や場所が少し変わっても消えたまま。別の所と、帖数が変わった所には出る', () => {
    let m = house();
    m.floors[0].openings[0].confidence = 0.3;
    m.floors[0].rooms[1].labeledTatami = 5;
    for (const d of readingDoubts(m)) m.confirmed = { ...(m.confirmed ?? {}), [d.key]: 'x' };
    m = JSON.parse(JSON.stringify(m));
    expect(readingDoubts(m)).toEqual([]);
    m.floors[0].openings[0].id = 'other';
    m.floors[0].openings[0].t0 += 90;
    m.floors[0].rooms[1].labelPos.x += 120;
    expect(readingDoubts(m)).toEqual([]);
    m.floors[0].openings[1].confidence = 0.3;
    m.floors[0].rooms[1].area += 2;
    expect(rules(m)).toEqual(['tatami', 'guess-opening']);
  });

  it('人が直した所（控えと違う所）には出さない', () => {
    const m = house();
    m.floors[0].openings[0].confidence = 0.3;
    m.floors[0].rooms[1].name = '室';
    keepAsRead(m);
    expect(rules(m)).toEqual(['guess-opening', 'no-name']);
    m.floors[0].openings[0].kind = 'door';
    m.floors[0].rooms[1].name = '書斎';
    expect(readingDoubts(m)).toEqual([]);
  });

  it('方眼の作り直しで確からしさが消えても、見ていない印は残る', () => {
    const m = house();
    m.floors[0].openings[0].confidence = 0.3;
    m.floors[0].openings[1].confidence = 0.3;
    m.floors[0].rooms[1].type = 'hall';
    m.floors[0].rooms[1].inferred = true;
    keepAsRead(m);
    expect(rules(m)).toEqual(['guess-opening', 'guess-opening', 'guess-name']);
    const f = m.floors[0];
    f.openings.splice(1, 1);
    for (const o of f.openings) delete o.confidence;
    for (const r of f.rooms) delete r.inferred;
    expect(rules(m)).toEqual(['guess-opening', 'guess-name']);
  });

  it('確認の一覧の同じ所の 1 件と、行き来する', () => {
    const m = house();
    m.floors[0].rooms[1].labeledTatami = 5;
    const [d] = readingDoubts(m);
    const t = { sev: 'check', title: 'a', detail: '', level: 1, lost: 1, also: [], rects: [d.rect], okKeys: ['ok:a'], score: { topic: 'area' } } as unknown as Todo;
    expect(todoKeysOf(d, [t, { ...t, level: 2 }, { ...t, rects: [d.rect, d.rect] }])).toEqual(['ok:a']);
    expect(doubtKeysOf(t, [d])).toEqual([d.key]);
  });
});

describe('お客様の目に触れる所には出さない', () => {
  it('共有リンクのデータに、控えと印の確認の記録を入れない（元のデータは変えない）', async () => {
    const { publicProject } = await import('../src/app/project');
    const m = house();
    keepAsRead(m);
    m.confirmed = { [`${DOUBT_PREFIX}1:tatami:0,0:5.0`]: 'x', 'ok:a': 'y' };
    const out = publicProject({ model: m } as unknown as Parameters<typeof publicProject>[0]);
    expect(JSON.stringify(out)).not.toMatch(/asRead|doubt:/);
    expect(out.model!.confirmed).toEqual({ 'ok:a': 'y' });
    expect(m.report.asRead).toBeTruthy();
  });

  it('図面（資料・図面出力の元）に印が入らない', () => {
    const plain = house();
    const m = house();
    for (const x of [plain, m]) x.floors[0].openings[0].confidence = 0.3;
    keepAsRead(m);
    expect(readingDoubts(m)).toHaveLength(1);
    m.confirmed = { [readingDoubts(m)[0].key]: 'x' };
    expect(floorPlanSvg(m, m.floors[0])).toBe(floorPlanSvg(plain, plain.floors[0]));
  });

  it('印を使うのは読み込みの画面だけ。体験リンクなどの入口からはたどれない', () => {
    const src = path.resolve(__dirname, '../src');
    const importsOf = (file: string): string[] => {
      const out: string[] = [];
      // 型だけの import は、出来上がりに残らない
      for (const m of readFileSync(file, 'utf8').matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'|(?:^|\n)\s*import\s+'(\.[^']+)'|[^.\w]import\(\s*'(\.[^']+)'/g)) {
        const base = path.resolve(path.dirname(file), m[1] ?? m[2] ?? m[3]);
        const hit = [`${base}.ts`, base, path.join(base, 'index.ts')].find((p) => p.endsWith('.ts') && existsSync(p));
        if (hit) out.push(hit);
      }
      return out;
    };
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => path.join(src, f));
    const users = files.filter((f) => importsOf(f).some((x) => /(readingDoubt|doubtMarks|readingRecord|readingRecordFold)\.ts$/.test(x))).map((f) => path.relative(src, f)).sort();
    expect(users).toEqual(['app/doubtMarks.ts', 'app/planEditor.ts', 'app/readingRecordFold.ts', 'app/steps/importStep.ts', 'core/readingRecord.ts'].filter((u) => users.includes(u)));
    expect(users).toContain('app/planEditor.ts');
    for (const entry of ['view.ts', 'render.ts', 'prompts.ts']) {
      const seen = new Set<string>();
      const walk = (f: string) => { if (!seen.has(f)) { seen.add(f); importsOf(f).forEach(walk); } };
      walk(path.join(src, entry));
      expect(seen.size).toBeGreaterThan(1);
      expect([...seen].filter((f) => /(readingDoubt|doubtMarks|readingRecord|readingRecordFold|planEditor|importStep)\.ts$/.test(f))).toEqual([]);
    }
  });
});

describe('読み違いの記録', () => {
  const edited = () => {
    const m = house();
    keepAsRead(m);
    const f = m.floors[0];
    f.rooms[1].name = '書斎';
    f.openings[0].kind = 'door'; // 引戸 → 開き戸
    f.openings.splice(1, 1); // 窓を 1 つ消した
    f.openings.push(op('w3', 'n', 'window', 1000, 1800)); // 窓を足した
    f.stairs = [{ id: 's1', kind: 'straight', minX: 0, minY: 0, maxX: 910, maxY: 2730, entry: 'S', goesUp: true }] as unknown as Floor['stairs'];
    f.planItems = [];
    return m;
  };

  it('直していなければ 0 件。控えの無い前の版の保存は null', () => {
    const m = house();
    expect(corrections(m)).toBeNull();
    keepAsRead(m);
    expect(corrections(m)).toEqual([]);
  });

  it('種類ごとに 追加・削除・変更 を数え、保存して開き直しても同じ', () => {
    const m = JSON.parse(JSON.stringify(edited())) as BuildingModel;
    const c = buildRecord(m)!.counts;
    expect(c['部屋名']).toEqual({ 追加: 0, 削除: 0, 変更: 1 });
    expect(c['戸']).toEqual({ 追加: 0, 削除: 0, 変更: 1 });
    expect(c['窓']).toEqual({ 追加: 1, 削除: 1, 変更: 0 });
    expect(c['階段']).toEqual({ 追加: 1, 削除: 0, 変更: 0 });
    expect(c['設備']).toEqual({ 追加: 0, 削除: 1, 変更: 0 });
    expect(c['部屋の範囲']).toEqual({ 追加: 0, 削除: 0, 変更: 0 });
  });

  it('階ごと動かしたのは 1 件、自動で置いた設備は数えない', () => {
    const m = house();
    const g = m.floors[0];
    g.rooms.push(room('r3', '納戸', 'storage', 7280, 0, 9100, 3640));
    keepAsRead(m);
    for (const w of g.walls) { w.a.x += 455; w.b.x += 455; }
    for (const r of g.rooms) { r.polygon = r.polygon.map((p) => ({ x: p.x + 455, y: p.y })); r.labelPos = { x: r.labelPos.x + 455, y: r.labelPos.y }; }
    for (const i of g.planItems!) i.x += 455;
    m.report.asRead!.floors[0].openings[0][6] = 0.3;
    expect(rules(m)).toEqual(['guess-opening']); // 動かしただけで印が消えない
    m.furniture = [{ level: 1, items: [...g.planItems!, { id: 'fi1', kind: 'toilet', x: 0, y: 0, rot: 0 }] }] as unknown as BuildingModel['furniture'];
    expect(corrections(m)).toEqual([{ kind: '階', change: '変更', level: 1, from: '重ね位置', to: '横 455・縦 0 mm' }]);
  });

  it('方眼の作り直しで動いただけの部屋は数えない', () => {
    const m = house();
    keepAsRead(m);
    const moved = JSON.parse(JSON.stringify(m.floors[0])) as Floor;
    moved.rooms[1].area += 3;
    keepRebuilt(m.report.asRead, 1, m.floors[0], () => moved);
    m.floors[0] = JSON.parse(JSON.stringify(moved));
    expect(corrections(m)).toEqual([]);
    m.floors[0].rooms[0].name = 'リビング';
    expect(corrections(m)).toHaveLength(1);
  });

  it('立面図・3D から足した窓は、人の直しに数えない', () => {
    const m = edited();
    const n = corrections(m)!.length;
    const before = snapshotRead(m);
    m.floors[0].openings.push(op('w9', 'e', 'window', 1000, 1800));
    absorbAuto(m, before);
    expect(corrections(m)).toHaveLength(n);
  });

  it('お客様名・物件名・住所・ファイル名・図面の文字・座標は入らない', () => {
    const m = edited();
    m.floors[0].rooms[0].name = '花子の部屋';
    m.floors[0].rooms[1].name = '山田商店 2F';
    (m.floors[0] as { notes?: unknown }).notes = [{ text: '山田様邸 世田谷区' }];
    m.report.warnings = ['山田様邸.pdf'];
    const s = JSON.stringify(buildRecord(m, new Date(2026, 0, 5)));
    expect(s).not.toMatch(/花子|山田|商店|世田谷|pdf|polygon|"x"/);
    expect(Object.keys(JSON.parse(s)).sort()).toEqual(['corrections', 'counts', 'date', 'drawing', 'format', 'marks']);
    expect(JSON.parse(s).date).toBe('2026-01-05');
  });

  it('部屋名は、住宅の普通の言葉だけでできているものだけ書く', () => {
    for (const n of ['LDK', '洋室(2)', 'ウォークインクローゼット', '主 寝 室', '子供部屋①', 'L・D・K', '階段下収納', 'ワンちゃん洗い場']) expect(plainRoomName(n, 'other'), n).not.toMatch(/^（/);
    for (const n of ['花子の部屋', 'タロちゃん', '山田室', 'ケンジルーム', 'LEO']) expect(plainRoomName(n, 'room'), n).toMatch(/決まった言葉でない名前/);
  });

  it('保存と一覧は端末の中だけ（通信しない）', () => {
    for (const f of ['core/readingRecord.ts', 'app/readingRecordFold.ts', 'core/asRead.ts', 'core/readingDoubt.ts', 'app/doubtMarks.ts']) expect(readFileSync(path.resolve(__dirname, '../src', f), 'utf8'), f).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|WebSocket|https?:\/\/(?!www\.w3)/);
  });
});
