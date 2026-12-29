/**
 * 「直す所・確かめる所」の一覧（読み込みの確認カード）。
 *
 * 点数の「失った点」（readingScore）・建築の検証（buildCheck）・高さの書き込み（heightTodo）が別々に並び、同じ階段の話が 3 行出ていたので、
 * 1 つの一覧にまとめる。同じ階の同じ物（同じ階段・同じ戸・同じ部屋）の指摘は 1 件にし、重い順に並べる。
 * 設計の注意（直下率・梁のスパンなど）は、読み取りの直しとは別の話なので入れない（designNotes）。
 */
import type { BuildingModel, ReadingNote } from './types';
import { okKey, readingScore, type ReadingScore, type ScoreFix } from '../parser/readingScore';
import type { WoodIssue } from '../parser/woodCheck';
import { woodCheck } from '../parser/woodCheck';
import { buildCheck, type BuildIssue } from './buildCheck';
import { heightTodos, type HeightTodo } from './heightTodo';

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

export interface Todo {
  /** 直す = このままでは資料に間違いが出る／見る = 合っているか確かめる */
  sev: 'fix' | 'check';
  title: string;
  detail: string;
  level?: number;
  /** 方眼で開いて囲む場所 */
  rects?: Rect[];
  /** 戻る点（0 = 点に入らない指摘） */
  lost: number;
  /** 同じ物についての、ほかの指摘の見出し */
  also: string[];
  /** 「図面どおり」を押したときの記録のキー。間違いが確かなもの（階が読めていないなど）には付けない */
  okKeys?: string[];
  score?: ScoreFix;
  build?: BuildIssue;
  height?: HeightTodo;
  /** ページと階の拾いの知らせ（parser/floorSheets.ts） */
  note?: ReadingNote;
}

type Topic = NonNullable<ScoreFix['topic']> | 'height';
const near = (a: Rect[] | undefined, b: Rect[] | undefined, gap: number) =>
  !!a && !!b && a.some((p) => b.some((q) => p.minX - gap <= q.maxX && q.minX - gap <= p.maxX && p.minY - gap <= q.maxY && q.minY - gap <= p.maxY));

const buildTopic = (i: BuildIssue): Topic => (i.target.type === 'stair' || /stair|updown/.test(i.kind) ? 'stair' : i.target.type === 'opening' ? 'door' : i.target.type === 'floor' ? 'floor' : i.target.type);

function buildRects(model: BuildingModel, i: BuildIssue): Rect[] | undefined {
  const f = model.floors.find((x) => x.level === i.level);
  const s = i.target.type === 'stair' ? f?.stairs.find((x) => x.id === i.target.id) : null;
  if (s) return [{ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY }];
  return i.at ? [{ minX: i.at.x - 400, minY: i.at.y - 400, maxX: i.at.x + 400, maxY: i.at.y + 400 }] : undefined;
}

export interface ReadingTodoResult {
  score: ReadingScore;
  todos: Todo[];
  /** 「図面どおり」と確認した所（取り消せる） */
  settled: { title: string; keys: string[] }[];
  /** 設計の注意（読み取りの直しではない） */
  design: WoodIssue[];
  /** 寸法・使い勝手の注意（通路や戸の幅・天井の低さなど）。読み取りの根拠の旗（Floor.weakSpots）を使う読み方のときだけ、todos から分ける */
  sizes: Todo[];
}

/** 読み取りの疑いではなく、寸法・使い勝手の注意か */
const SIZE_KINDS = new Set(['door-narrow', 'door-hits-wall', 'stair-width', 'stair-landing', 'ceiling-low']);
const isSizeNote = (t: Todo) => t.sev === 'check' && !t.also.length && (t.build ? SIZE_KINDS.has(t.build.kind) : /^narrow-/.test(t.score?.issue?.id ?? ''));

export function readingTodo(model: BuildingModel, opts: { wood?: WoodIssue[]; build?: BuildIssue[] } = {}): ReadingTodoResult {
  const wood = opts.wood ?? woodCheck(model);
  const build = opts.build ?? buildCheck(model);
  const score = readingScore(model, wood);
  const list: (Todo & { topic: Topic })[] = [];
  const push = (t: Todo & { topic: Topic }) => {
    // 同じ階の同じ物は 1 件に: 階段・戸・部屋は場所が重なるもの。場所の分からない階段どうしは、その階の 1 件とみなす
    const same = list.find((x) => x.level === t.level && x.topic === t.topic && (t.topic === 'stair' ? !x.rects || !t.rects || near(x.rects, t.rects, 200) : (t.topic === 'door' || t.topic === 'room' || t.topic === 'window') && t.rects?.length === 1 && x.rects?.length === 1 && near(x.rects, t.rects, t.topic === 'door' ? 200 : -200)));
    if (!same) {
      list.push(t);
      return;
    }
    if (t.title !== same.title && !same.also.includes(t.title)) same.also.push(t.title);
    same.lost += t.lost;
    if (t.sev === 'fix') same.sev = 'fix';
    same.okKeys = same.okKeys && t.okKeys ? [...same.okKeys, ...t.okKeys] : undefined;
    same.build ??= t.build;
    same.rects ??= t.rects;
  };
  for (const f of score.fixes)
    push({ sev: f.critical ? 'fix' : 'check', topic: f.topic ?? 'floor', title: f.title, detail: f.detail, level: f.level, rects: f.rects, lost: f.lost, also: [], okKeys: f.topic === 'floor' ? undefined : [f.key ?? f.title].map(okKey), score: f });
  for (const i of build) {
    if (i.severity === 'note' || model.confirmed?.[okKey(i.title)]) continue;
    push({ sev: i.severity === 'critical' ? 'fix' : 'check', topic: buildTopic(i), title: i.title, detail: i.advice, level: i.level, rects: buildRects(model, i), lost: 0, also: [], okKeys: i.severity === 'critical' ? undefined : [okKey(i.title)], build: i });
  }
  for (const n of model.report?.sheetNotes ?? []) {
    // 階を足したあと・消したあと・「図面どおり」と確かめたあとは出さない。点数の側が同じ階のことを言っていれば、そちらに任せる
    const there = model.floors.some((f) => f.level === n.level);
    if (n.level != null && (n.missing ? there : !there)) continue;
    if (model.confirmed?.[okKey(n.title)]) continue;
    // 上の階はあるのに間の階が無い: 図面どおりのはずがないので「図面どおり」は付けない
    const gap = !!n.missing && model.floors.some((f) => f.level > n.level!);
    if (n.missing && score.fixes.some((f) => f.title === `${n.level}階の平面図が読めていません`)) continue;
    push({ sev: n.sev, topic: 'floor', title: n.title, detail: n.detail, level: n.missing ? undefined : n.level, lost: 0, also: [], okKeys: gap ? undefined : [okKey(n.title)], note: n });
  }
  for (const h of heightTodos(model)) push({ sev: 'check', topic: 'height', title: h.title, detail: h.detail, level: h.level, rects: h.rects, lost: 0, also: [], okKeys: [h.key], height: h });
  const rank = (t: Todo) => (t.sev === 'fix' ? 0 : 1);
  // 階が丸ごと無いことは、ほかの指摘（階段がつながらない・上の階が広い）の元なので、いちばん先に出す
  const lead = (t: Todo) => (t.note?.missing ? 0 : 1);
  list.sort((a, b) => rank(a) - rank(b) || lead(a) - lead(b) || b.lost - a.lost || (a.level ?? 9) - (b.level ?? 9));
  const used = new Set(score.fixes.map((f) => f.issue?.id).filter(Boolean));
  const settled = [
    ...score.settled.map((f) => ({ title: f.title, keys: [okKey(f.key ?? f.title)] })),
    ...build.filter((i) => i.severity !== 'note' && model.confirmed?.[okKey(i.title)] && !score.settled.some((f) => f.title === i.title)).map((i) => ({ title: i.title, keys: [okKey(i.title)] })),
    ...(model.report?.sheetNotes ?? []).filter((n) => model.confirmed?.[okKey(n.title)]).map((n) => ({ title: n.title, keys: [okKey(n.title)] })),
    ...Object.keys(model.confirmed ?? {}).filter((k) => k.startsWith('height:')).map((k) => ({ title: `「${k.split(':').slice(3).join(':')}」`, keys: [k] })),
  ];
  const settledIds = new Set(score.settled.map((f) => f.issue?.id));
  const all: Todo[] = list.map(({ topic: _t, ...t }) => t);
  const split = model.floors.some((f) => f.weakSpots);
  return { score, todos: split ? all.filter((t) => !isSizeNote(t)) : all, sizes: split ? all.filter(isSizeNote) : [], settled, design: wood.filter((i) => !used.has(i.id) && !settledIds.has(i.id)) };
}

/** 一覧の見出し（1 行）。残りが 0 のときだけ「良好」と言う */
export function todoHeadline(r: Pick<ReadingTodoResult, 'score' | 'todos'>): string {
  const fix = r.todos.filter((t) => t.sev === 'fix').length;
  const check = r.todos.length - fix;
  if (r.score.grade === 'poor' && r.score.score < 30) return '間取りがほとんど読めていません';
  if (fix) return `直す所が ${fix} 件あります${check ? `（ほかに見る所 ${check} 件）` : ''}`;
  if (check) return `だいたい読めています。見る所が ${check} 件あります`;
  return '図面と食い違う所は見つかっていません';
}

/**
 * 「読み取りのメモ」を短くまとめる: 階・部屋・寸法だけが違う同じ文は 1 行に（「…（3 か所）」）、確かめてほしいもの（要確認・違えば・確かめて）を先に。
 */
export function groupNotes(notes: string[]): { text: string; items: string[]; ask: boolean; level?: number }[] {
  const lv = (s: string) => {
    const m = /^(地下)?(\d)階/.exec(s);
    return m ? (m[1] ? 1 - Number(m[2]) : Number(m[2])) : undefined;
  };
  const shape = (s: string) =>
    s
      .replace(/^(地下)?\d階(と ?(地下)?\d ?階)?[^:：]{0,14}[:：]\s*/, '')
      .replace(/[^、。（）]{1,14}との壁/g, '＊との壁')
      .replace(/「[^」]*」/g, '「」')
      .replace(/（[^（）]*）/g, '')
      .replace(/戸を置|引戸を置/g, '戸を置')
      .replace(/[\d,.×]+/g, '#')
      .slice(0, 40);
  const out: { key: string; text: string; items: string[]; ask: boolean; level?: number }[] = [];
  for (const n of notes) {
    const key = shape(n);
    const g = out.find((x) => x.key === key);
    if (g) {
      g.items.push(n);
      if (g.level !== lv(n)) g.level = undefined;
    } else out.push({ key, text: n, items: [n], ask: /要確認|違えば|違うとき|確かめて|確かめられ|推定/.test(n), level: lv(n) });
  }
  return out.sort((a, b) => Number(b.ask) - Number(a.ask)).map(({ key: _k, ...g }) => g);
}
