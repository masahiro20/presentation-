/** 点数と「直す所・見る所」: 間違いが残っていれば「良好」と言わない／直っている所の警告を残さない／同じ物は 1 件に */
import { afterEach, describe, expect, it } from 'vitest';
import { BLOCKED_MAX, okKey, readingScore, gateScore, guessedOf } from '../src/parser/readingScore';
import { groupNotes, readingTodo, todoHeadline } from '../src/core/readingTodo';
import { heightTodos } from '../src/core/heightTodo';
import { assessReadiness, unknownsOf } from '../src/core/readiness';
import { woodCheck, woodCheckRaw } from '../src/parser/woodCheck';
import type { BuildingModel } from '../src/core/types';
import { parseSample } from './pdfNode';

const g = globalThis as { __NO_SCORE_TRUTH?: boolean };
afterEach(() => { delete g.__NO_SCORE_TRUTH; });
const load = (): Promise<BuildingModel> => parseSample('sample_house_A3.pdf').then((m) => structuredClone(m));

describe('間違いが残っているのに「良好」と言わない', () => {
  it('階段が読めていない・建築面積が 15% 違う家は 70 点まで、直す所が先頭', async () => {
    const a = await load();
    a.floors[0].stairs = [];
    const b = await load();
    b.report.areaTable = { ...(b.report.areaTable ?? {}), build: 200 };
    for (const m of [a, b]) {
      const rs = readingScore(m);
      expect(rs.score).toBeLessThanOrEqual(BLOCKED_MAX);
      expect(rs.grade).not.toBe('good');
      expect(rs.fixes[0].critical).toBe(true);
      const r = assessReadiness(m);
      expect(r.verdict).toBe('fix');
      expect(r.verdictLabel).not.toMatch(/良好/);
    }
    g.__NO_SCORE_TRUTH = true;
    expect(readingScore(b).score).toBeGreaterThan(BLOCKED_MAX);
  });
  it('補って置いた戸は階ごとに 1 件。「図面どおり」で消えて点が戻り、別の戸を補うとまた出る', async () => {
    const m = await load();
    const f = m.floors[0];
    const full = readingScore(m).score;
    const doors = f.openings.filter((o) => o.kind === 'door' || o.kind === 'sliding');
    doors[0].confidence = doors[1].confidence = 0.5;
    const rs = readingScore(m);
    const hit = rs.fixes.filter((x) => /補って置いた/.test(x.title));
    expect(hit).toHaveLength(1);
    expect(hit[0].rects).toHaveLength(2);
    expect(rs.score).toBe(full - 2);
    m.confirmed = { [okKey(hit[0].key!)]: 'x' };
    expect(readingScore(m).score).toBe(full);
    expect(readingScore(m).fixes.some((x) => /補って置いた/.test(x.title))).toBe(false);
    doors[2].confidence = 0.5;
    expect(readingScore(m).fixes.some((x) => /補って置いた/.test(x.title))).toBe(true);
  });
  it('補って置いた戸は、種類や位置を直すと一覧から消える（直していない戸は残る）', async () => {
    const m = await load();
    const doors = m.floors[0].openings.filter((o) => o.kind === 'door' || o.kind === 'sliding');
    doors[0].confidence = doors[1].confidence = 0.5;
    m.report.guessed = guessedOf(m.floors);
    const hit = () => readingScore(m).fixes.filter((x) => /補って置いた/.test(x.title)).flatMap((x) => x.rects ?? []).length;
    expect(hit()).toBe(2);
    doors[0].t0 += 100;
    doors[0].t1 += 100;
    expect(hit()).toBe(1);
    doors[1].kind = doors[1].kind === 'door' ? 'sliding' : 'door';
    expect(hit()).toBe(0);
  });
  it('読み方を選ぶ点（gateScore）は、確認や補った戸で動かない', async () => {
    const m = await load();
    const before = gateScore(m);
    m.floors[0].openings.find((o) => o.kind === 'door')!.confidence = 0.5;
    expect(gateScore(m)).toBe(before);
  });
});

describe('直っているのに警告を残さない', () => {
  it('階段の部屋の「幅が狭い」は、階段が読めていれば出さない', async () => {
    const m = await load();
    const f = m.floors[0];
    const s = f.stairs[0];
    // 折り返しの内側の壁を挟んで、コの字の細い区画になった階段の部屋
    const [x0, x1, y0, y1] = [s.minX, s.maxX, s.minY, s.maxY];
    const r = f.rooms.find((q) => q.type === 'stairs')!;
    r.polygon = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x1 - 750, y: y1 }, { x: x1 - 750, y: y0 + 750 }, { x: x0 + 750, y: y0 + 750 }, { x: x0 + 750, y: y1 }, { x: x0, y: y1 }];
    const id = `narrow-${f.level}-${r.id}`;
    expect(woodCheckRaw(m).some((i) => i.id === id)).toBe(true);
    expect(woodCheck(m).some((i) => i.id === id)).toBe(false);
  });
  it('図面に 1 つの名前で書いてある「WIC・トイレ」は「一続き」と言わない', async () => {
    const m = await load();
    m.floors[0].rooms.find((q) => q.type === 'closet' || q.type === 'storage' || q.type === 'hall')!.name = '物入・トイレ';
    expect(woodCheck(m).some((i) => i.id === 'merged-1')).toBe(true);
    m.report.drawnNames = ['物入･トイレ'];
    expect(woodCheck(m).some((i) => i.id === 'merged-1')).toBe(false);
  });
  it('縮尺が寸法線から決まっていれば「不明」と言わない', async () => {
    const m = await load();
    m.report.scaleSource = 'dimension';
    m.report.scaleDenominator = null;
    expect(unknownsOf(m).some((u) => u.key === 'scale')).toBe(false);
  });
});

describe('一覧', () => {
  it('同じ階段の話は 1 件にまとまり、重い順。残りが 0 のときだけ「見つかっていません」', async () => {
    const m = await load();
    const s = m.floors[0].stairs[0];
    s.maxY = s.minY + 700;
    const r = readingTodo(m);
    expect(r.todos.filter((t) => t.level === 1 && /階段/.test(t.title))).toHaveLength(1);
    expect(r.todos[0].sev).toBe('fix');
    expect(r.todos[0].rects?.length).toBeGreaterThan(0);
    expect(todoHeadline(r)).toMatch(/直す所が/);
    expect(todoHeadline({ score: r.score, todos: [] })).toMatch(/見つかっていません/);
  });
  it('読み取りのメモ: 部屋と寸法だけ違う同じ文は 1 行にまとめ、確かめるものを先に', () => {
    const n = groupNotes([
      '3ページ目: 図面名が「立面図」のページなので平面図としては読みません',
      '1階 物入: 戸が読めなかったので、洋室との壁に引戸を置きました（違えば方眼で位置・種類を直せます）',
      '2階 トイレ: 戸が読めなかったので、階段との壁に戸を置きました（違えば方眼で位置・種類を直せます）',
    ]);
    expect(n).toHaveLength(2);
    expect(n[0].ask).toBe(true);
    expect(n[0].items).toHaveLength(2);
  });
});

describe('高さの書き込みの要確認', () => {
  it('1 階の床を上げるボタンで上の階も動き、済んだら消える', async () => {
    const m = await load();
    const f = m.floors[0];
    f.heightNotes = [{ kind: 'footing', state: 'ask', house: true, text: '基礎を200ほど上げる', x: 0, y: 0, value: 200, was: f.elevation }];
    const e1 = m.floors[1].elevation;
    const t = heightTodos(m);
    expect(t).toHaveLength(1);
    t[0].fix!.apply(m);
    expect(m.floors[1].elevation).toBe(e1 + 200);
    expect(heightTodos(m)).toHaveLength(0);
  });
  it('「確認した」で消える。部屋の天井を入れても消える', async () => {
    const m = await load();
    const f = m.floors[0];
    const r = f.rooms.find((q) => q.type === 'hall')!;
    f.heightNotes = [{ kind: 'lowCeiling', state: 'ask', text: '天井低い H2200', x: 0, y: 0, value: 2200, rooms: [{ x: r.labelPos.x, y: r.labelPos.y, name: r.name }] }];
    const t = heightTodos(m)[0];
    m.confirmed = { [t.key]: 'x' };
    expect(heightTodos(m)).toHaveLength(0);
    delete m.confirmed;
    t.fix!.apply(m);
    expect(r.ceilingHeight).toBe(2200);
    expect(heightTodos(m)).toHaveLength(0);
  });
});
