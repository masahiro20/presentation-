// 階とページの拾い: 見出しの言葉のちがい・見出しの無い図・同じ階の図が何枚もある PDF・足りない階のお知らせ・何枚かに分かれた PDF
import { afterEach, describe, expect, it } from 'vitest';
import { fileFloor, floorLabels, floorSheetNotes, moreFloorTitles, oneSheetPerFloor, sheetFloor } from '../src/parser/floorSheets';
import { byFileName, joinPages, pageScaleRatios, pageWorth, rotatePage, thinPages, uprightPage } from '../src/parser/pageFrame';
import { parseScaleText, PT_TO_MM } from '../src/parser/scale';
import { modelFromVectors, pagesToRead } from '../src/parser/index';
import { readingTodo } from '../src/core/readingTodo';
import type { PageVectors, RawText } from '../src/parser/pdfExtract';

const G = globalThis as Record<string, unknown>;
const SWITCHES = ['SHEET_TITLES', 'FILE_FLOOR', 'ENTRANCE_FLOOR', 'ONE_SHEET', 'SHEET_NOTES', 'PAGE_SCALE', 'UPRIGHT', 'PICK_PAGES', 'PAGE_DETAIL', 'SCAN_UPPER'];
afterEach(() => SWITCHES.forEach((s) => delete G[`__NO_${s}`]));

const T = (str: string, x: number, y: number, size = 300) => ({ str, x, y, size, angle: 0 });
type Plan = Parameters<typeof moreFloorTitles>[0][number];
/** w × h の外壁だけの図。中に室名を置く */
function plan(pageIndex: number, minX: number, minY: number, names: string[] = [], floorHint: number | null = null, w = 9000, h = 7000): Plan {
  const c = [{ x: minX, y: minY }, { x: minX + w, y: minY }, { x: minX + w, y: minY + h }, { x: minX, y: minY + h }];
  return { pageIndex, bbox: { minX, minY, maxX: minX + w, maxY: minY + h }, floorHint, walls: c.map((a, i) => ({ a, b: c[(i + 1) % 4] })), texts: names.map((n, i) => T(n, minX + 1000 + i * 500, minY + 2000)) };
}

describe('図の名前の中の階', () => {
  it.each([
    ['2階電灯コンセント設備工事', 2],
    ['平面図-2F', 2],
    ['１階平面図　S=1/100', 1],
    ['３Ｆ ＰＬＡＮ', 3],
    ['二階平面詳細図', 2],
    ['地下1階平面図', 0],
  ])('%s → %s', (s, f) => expect(sheetFloor(s)).toBe(f));
  it.each(['2階床伏図', '▽1階延焼ライン', '1階平面図、2階平面図', '2階建て', '1階床面積', '1階天井高さ', '2階 立面図'])('%s は間取りの見出しではない', (s) => expect(sheetFloor(s)).toBeNull());
  it('ファイルの名前', () => {
    expect(fileFloor('山の家_2階平面図.pdf')).toBe(2);
    expect(fileFloor('plan-1F.pdf')).toBe(1);
    expect(fileFloor('2階建ての家.pdf')).toBeNull();
    expect(fileFloor('1階2階.pdf')).toBeNull();
  });
  it('「2 階」「平 面 図」に分かれた見出しをつなぐ。離れた言葉とはつながない', () => {
    expect(floorLabels([T('2 階', 1000, 1000), T('平 面 図', 2200, 1000)]).map((l) => l.floor)).toEqual([2]);
    expect(floorLabels([T('2 階', 1000, 1000), T('平 面 図', 2200, 3000)])).toEqual([]);
  });
});

describe('見出しで決まらなかった図の階', () => {
  it('設備図の見出しでも階が分かる', () => {
    const run = () => {
      const p = plan(0, 0, 0);
      moreFloorTitles([p], [{ pageIndex: 0, texts: [T('2階電灯コンセント設備工事', 20000, 15000)] }]);
      return p.floorHint;
    };
    expect(run()).toBe(2);
    G.__NO_SHEET_TITLES = true;
    expect(run()).toBeNull();
  });
  it('残った見出しと図の数が合わないときは決めない', () => {
    const a = plan(0, 0, 0);
    const b = plan(0, 12000, 0);
    moreFloorTitles([a, b], [{ pageIndex: 0, texts: [T('2階照明図', 4000, 8000)] }]);
    expect([a.floorHint, b.floorHint]).toEqual([null, null]);
  });
  it('見出しが無ければ、玄関のある図が 1 階（右や後ろのページにあっても）', () => {
    const run = () => {
      const a = plan(0, 0, 0, ['洋室', '寝室']);
      const b = plan(1, 0, 0, ['玄関', 'LDK']);
      moreFloorTitles([a, b], [{ pageIndex: 0, texts: a.texts }, { pageIndex: 1, texts: b.texts }]);
      return [a.floorHint, b.floorHint];
    };
    expect(run()).toEqual([null, 1]);
    G.__NO_ENTRANCE_FLOOR = true;
    expect(run()).toEqual([null, null]);
  });
  it('図面に階が無ければ、ファイルの名前の階', () => {
    const run = () => {
      const a = plan(0, 0, 0, ['洋室']);
      moreFloorTitles([a], [{ pageIndex: 0, texts: a.texts, source: '3階.pdf' }]);
      return a.floorHint;
    };
    expect(run()).toBe(3);
    G.__NO_FILE_FLOOR = true;
    expect(run()).toBeNull();
  });
});

describe('同じ階の図が何枚もある PDF', () => {
  const names1 = ['玄関', 'LDK', '洗面室', '浴室', 'トイレ'];
  const pages = [
    { pageIndex: 0, texts: [T('1階平面詳細図', 0, 0)] },
    { pageIndex: 1, texts: [T('1階平面図', 0, 0)] },
    { pageIndex: 2, texts: [T('1階電灯図', 0, 0)] },
    { pageIndex: 3, texts: [T('コンセント', 0, 0)] },
  ];
  const run = () => {
    const plans = [plan(0, 0, 0, names1, 1), plan(1, 0, 0, names1, 1), plan(2, 0, 0, names1, 1), plan(3, 0, 0, names1, null)];
    return oneSheetPerFloor(plans, pages);
  };
  it('平面図を 1 枚だけ使い、使わなかったページを残す。階の書いていない同じ図も数えない', () => {
    const r = run();
    expect(r.plans.map((p) => p.pageIndex)).toEqual([1]);
    expect(r.dropped.map((d) => [d.plan.pageIndex, d.level, d.kept.pageIndex])).toEqual([[0, 1, 1], [2, 1, 1], [3, 1, 1]]);
    G.__NO_ONE_SHEET = true;
    expect(run().plans).toHaveLength(4);
  });
  it('室名の合わない図は 2 枚目の図ではなく別の階: 落とさない', () => {
    const up = plan(1, 0, 0, ['主寝室', '洋室', '納戸', 'ホール'], 1);
    const r = oneSheetPerFloor([plan(0, 0, 0, names1, 1), up], [pages[0], { pageIndex: 1, texts: [T('1階平面図', 0, 0), T('2階平面図', 9000, 0)] }]);
    expect(r.dropped).toEqual([]);
    expect(up.floorHint).toBe(2);
  });
  it('室名の少ない図（部分図）は、名前が平面図でも選ばない', () => {
    const r = oneSheetPerFloor([plan(0, 0, 0, names1, 1), plan(1, 0, 0, ['玄関'], 1)], pages);
    expect(r.plans.map((p) => p.pageIndex)).toEqual([0]);
  });
});

describe('足りない階のお知らせ', () => {
  const fl = (level: number, goesUp = false) => ({ level, rooms: [1], stairs: goesUp ? [{ goesUp }] : [] });
  const pg = (pageIndex: number, ...s: string[]) => ({ pageIndex, texts: s.map((str) => ({ str })) });
  const titles = (o: Parameters<typeof floorSheetNotes>[0]) => floorSheetNotes(o).map((n) => n.title);
  it('間の階・面積表の階・上る階段の先の階が無い', () => {
    expect(titles({ floors: [fl(1), fl(3)], pages: [] })).toEqual(['2階の図が見つかりません']);
    expect(titles({ floors: [fl(1)], pages: [], areaTable: { 1: 60, 2: 40 } })).toEqual(['2階の図が見つかりません']);
    expect(titles({ floors: [fl(1, true)], pages: [pg(0, 'LDK')] })).toEqual(['2階の図が見つかりません']);
    G.__NO_SHEET_NOTES = true;
    expect(titles({ floors: [fl(1), fl(3)], pages: [] })).toEqual([]);
  });
  it('見出しはあるのに読めない階は「壁が読めません」とページ番号', () => {
    const [n] = floorSheetNotes({ floors: [fl(1)], pages: [pg(0, '1階平面図'), pg(1, '2階平面図')] });
    expect(n.title).toBe('2階の壁が読めません');
    expect(n.detail).toContain('2 ページ目');
  });
  it('そろっている家・ロフトだけの平屋には何も出さない', () => {
    expect(titles({ floors: [fl(1, true), fl(2)], pages: [pg(0, '1階平面図', '2階平面図')] })).toEqual([]);
    expect(titles({ floors: [fl(1, true)], pages: [pg(0, 'ロフト')] })).toEqual([]);
  });
  it('読めない PDF: 画像だけのときだけ「画像の図面」と言う', () => {
    expect(titles({ floors: [], pages: [{ ...pg(0), segments: [], images: [{}] }] })).toEqual(['画像の図面なので読めません']);
    expect(titles({ floors: [], pages: [{ ...pg(0, '1階平面図'), segments: new Array(900), images: [] }] })).toEqual(['平面図の壁が読めません']);
    expect(titles({ floors: [], pages: [{ ...pg(0, '見積'), segments: new Array(900), images: [] }] })).toEqual(['平面図が見つかりません']);
  });
});

// ── ページの読み方（pt の世界） ──
const text = (str: string, cx: number, cy: number, size = 8, angle = 0): RawText => ({ str, cx, cy, size, width: str.length * size * 0.6, angle }) as RawText;
type Rect = [number, number, number, number];
/** 灰色に塗った壁の四角と室名で作った、1 階分の平面図のページ（9.1 × 7.28 m・左右 2 列 × 上下 2 段の部屋） */
function sheet(pageIndex: number, den: number, names: [string, string, string, string], title: string): PageVectors {
  const k = 1 / (den * PT_TO_MM); // mm → pt
  const [ox, oy] = [150, 150];
  const P = (x: number, y: number) => ({ x: ox + x * k, y: oy + y * k });
  const walls: Rect[] = [[-60, -60, 9160, 60], [-60, 7220, 9160, 7340], [-60, -60, 60, 7340], [9040, -60, 9160, 7340], [4490, -60, 4610, 2000], [4490, 2800, 4610, 5000], [4490, 5800, 4610, 7340], [-60, 3580, 9160, 3700]];
  const v: PageVectors = { pageIndex, width: 1191, height: 842, segments: [], curves: [], fills: [], texts: [] };
  const line = (a: { x: number; y: number }, b: { x: number; y: number }, source: 'stroke' | 'fill', color = '#000000') => v.segments.push({ a, b, width: 0.3, dashed: false, source, color } as PageVectors['segments'][number]);
  for (const [x0, y0, x1, y1] of walls) {
    const poly = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
    v.fills.push({ polygon: poly, color: '#808080' } as PageVectors['fills'][number]);
    poly.forEach((q, i) => {
      line(q, poly[(i + 1) % 4], 'fill', '#808080');
      line(q, poly[(i + 1) % 4], 'stroke');
    });
  }
  [[2275, 1800], [6825, 1800], [2275, 5400], [6825, 5400]].forEach(([x, y], i) => v.texts.push(text(names[i], P(x, y).x, P(x, y).y)));
  // 上と左の寸法（910 × 10・910 × 8）
  for (const [n, dir] of [[10, 'x'], [8, 'y']] as const)
    for (let i = 0; i < n; i++) {
      const [a, b] = dir === 'x' ? [P(i * 910, -900), P((i + 1) * 910, -900)] : [P(-900, i * 910), P(-900, (i + 1) * 910)];
      line(a, b, 'stroke');
      v.texts.push(dir === 'x' ? text('910', (a.x + b.x) / 2, a.y - 3, 4) : text('910', a.x - 3, (a.y + b.y) / 2, 4, -Math.PI / 2));
    }
  // 図面枠
  const c = [{ x: 20, y: 20 }, { x: 1171, y: 20 }, { x: 1171, y: 822 }, { x: 20, y: 822 }];
  c.forEach((q, i) => line(q, c[(i + 1) % 4], 'stroke'));
  v.texts.push(text(title, P(4500, 8600).x, P(4500, 8600).y, 10));
  return v;
}
const F1 = (den = 100, title = '1階平面図') => sheet(0, den, ['玄関', 'LDK', '洗面室', '浴室'], title);
const F2 = (den = 100, title = '2階平面図') => sheet(1, den, ['主寝室', '洋室', 'ホール', '納戸'], title);
const shape = (pages: PageVectors[]) => modelFromVectors(pages).floors.map((f) => `${f.level}: ${f.rooms.map((r) => `${r.name} ${r.area.toFixed(1)}`).sort().join(' ')}`);

describe('ページごとの読み方', () => {
  const want = shape([F1(), F2()]);
  it('作った図面が 2 階とも読める', () => {
    expect(want).toHaveLength(2);
    expect(want[0]).toContain('LDK 1');
    expect(want[1]).toContain('主寝室 1');
  });
  it('階ごとに縮尺が違っても同じ広さ', () => {
    expect(shape([F1(100), F2(50)])).toEqual(want);
    expect([...pageScaleRatios([F1(100), F2(50)], 100 * PT_TO_MM)].map(([p, r]) => [p, Math.round(r * 100) / 100])).toEqual([[0, 1], [1, 0.5]]);
    // 縮尺の違うページが多数でも（立面図・屋根伏図が 1/60）、平面図の縮尺で報告する
    const roof = { ...sheet(2, 50, ['', '', '', ''], '屋根伏図'), texts: sheet(2, 50, ['', '', '', ''], '屋根伏図').texts.flatMap((t) => (t.str ? [t] : [])) };
    expect(modelFromVectors([F1(100), F2(100), roof]).report.scaleDenominator).toBe(100);
    G.__NO_PAGE_SCALE = true;
    expect(shape([F1(100), F2(50)])).not.toEqual(want);
  });
  it('90°・180°・270° 回ったページも同じ', () => {
    for (const k of [1, 2, 3] as const) expect(shape([rotatePage(F1(), k), rotatePage(F2(), k)])).toEqual(want);
    G.__NO_UPRIGHT = true;
    expect(uprightPage(rotatePage(F1(), 1)).width).toBe(842);
  });
  it('横倒しの立面図は、縦書きの寸法が多くても見出しの向きで起こす。見出しが 4 つ無ければ動かさない', () => {
    const elev = (n: number): PageVectors => {
      const p = F1();
      const mk = (str: string, i: number, angle: number) => ({ ...p.texts[0], str, cx: 100 + i * 60, cy: 300, angle });
      const texts = [...['南側', '立面図', '東側', '立面図'].slice(0, n).map((s, i) => mk(s, i, 0)), ...Array.from({ length: 6 }, (_, i) => mk('2,850（階高）', i, -Math.PI / 2))];
      return { ...p, texts };
    };
    const w = elev(4).width;
    expect(uprightPage(rotatePage(elev(4), 1)).width).toBe(w);
    expect(uprightPage(rotatePage(elev(2), 1)).width).not.toBe(w);
    expect(uprightPage(elev(4)).width).toBe(w);
  });
  it('1 つの PDF でも、階ごとに分けた PDF でも、選んだ順が違っても同じ', () => {
    const files = [{ name: '2階.pdf', pages: [{ ...F2(), pageIndex: 0 }] }, { name: '1階.pdf', pages: [F1()] }];
    const joined = joinPages([...files].sort(byFileName));
    expect(joined.map((p) => [p.pageIndex, p.source])).toEqual([[0, '1階.pdf'], [1, '2階.pdf']]);
    expect(shape(joined)).toEqual(want);
    expect(shape(joinPages(files))).toEqual(want);
  });
  it('見出しの無い 2 枚が逆の順で入っていても、玄関のある図が 1 階', () => {
    expect(shape([{ ...F2(100, '図'), pageIndex: 0 }, { ...F1(100, '図'), pageIndex: 1 }])).toEqual(want);
    G.__NO_ENTRANCE_FLOOR = true;
    expect(shape([{ ...F2(100, '図'), pageIndex: 0 }, { ...F1(100, '図'), pageIndex: 1 }])).not.toEqual(want);
  });
  it('3 階が抜けた図面は、読み込みの「直す所」のいちばん上に出る。上の階が読めないだけなら、確認すると消える', () => {
    const m = modelFromVectors([F1(), F2(100, '3階平面図')]);
    expect(m.floors.map((f) => f.level)).toEqual([1, 3]);
    const at = () => readingTodo(m).todos.find((t) => t.title === '2階の図が見つかりません');
    expect(at()?.sev).toBe('fix');
    expect(readingTodo(m).todos[0].title).toBe('2階の図が見つかりません');
    // 間の階が無いのは確かな間違いなので「図面どおり」は付けない
    expect(at()?.okKeys).toBeUndefined();
    const m2 = modelFromVectors([F1(), { ...F2(), segments: [], fills: [] }]);
    const top = () => readingTodo(m2).todos.find((t) => t.title === '2階の壁が読めません');
    expect(top()).toBeDefined();
    m2.confirmed = { [top()!.okKeys![0]]: 'x' };
    expect(top()).toBeUndefined();
  });
  it('字の間の空いた縮尺・よくある縮尺を読む', () => {
    expect(parseScaleText([text('S : 1 / 1 0 0', 0, 0)])).toBe(100);
    expect(parseScaleText([text('S=1/75', 0, 0)])).toBe(75);
    expect(parseScaleText([text('1/75', 0, 0)])).toBeNull();
  });
  it('ページの多い PDF では、平面図・立面図のページを選ぶ', () => {
    const p = (...s: string[]) => pageWorth(s.map((str) => ({ str })));
    expect(p('2階平面図', '寝室', '洋室')).toBeGreaterThan(p('南立面図'));
    expect(p('南立面図')).toBeGreaterThan(p('建具表', 'トイレ'));
  });
  it('12 ページを超える PDF では、後ろに綴じた平面図も読むページに入る', async () => {
    const doc = { numPages: 30, getPage: async (i: number) => ({ getTextContent: async () => ({ items: [{ str: i === 25 ? '2階平面図' : i === 24 ? '1階平面図' : '仕上表' }] }) }) } as unknown as Parameters<typeof pagesToRead>[0];
    const got = await pagesToRead(doc);
    expect(got).toHaveLength(12);
    expect(got).toEqual(expect.arrayContaining([24, 25]));
    G.__NO_PICK_PAGES = true;
    expect(await pagesToRead(doc)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
  it('平面詳細図の読み方は、はっきりしたページだけ別に決める', () => {
    const v: Record<number, { adopt: boolean; worse: boolean; reasons: string[] }> = {
      0: { adopt: true, worse: false, reasons: ['階 0→1（読めるようになった）'] },
      1: { adopt: false, worse: true, reasons: ['戸の数の常識外れ 0→2（悪化）'] },
      2: { adopt: false, worse: true, reasons: ['戸の数の常識外れ 0→2（悪化）', '名前の付いた部屋 5→6'] },
    };
    expect([...thinPages([0, 1, 2], false, (p) => v[p])]).toEqual([0]);
    expect([...thinPages([0, 1, 2], true, (p) => v[p])]).toEqual([0, 2]);
    G.__NO_PAGE_DETAIL = true;
    expect([...thinPages([0, 1, 2], false, (p) => v[p])]).toEqual([]);
  });
  it('画像の図面に並ぶ 2 つの図は、片方の部屋が少なくても 1 階と 2 階。2 階は 1 階の真上に重ねる', () => {
    const [w, h] = [1700, 900];
    const mask = new Uint8Array(w * h);
    const bar = (x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y < y1; y++) mask.fill(1, y * w + x0, y * w + x1); };
    const box = (x: number, y: number, bw: number, bh: number) => { bar(x, y, x + bw, y + 8); bar(x, y + bh - 8, x + bw, y + bh); bar(x, y, x + 8, y + bh); bar(x + bw - 8, y, x + bw, y + bh); };
    box(150, 200, 540, 440); bar(420, 200, 428, 640); bar(150, 420, 690, 428);
    // 2 階: 外壁は同じくらいの大きさ。右半分は壁が途切れていて部屋にならない
    box(1000, 200, 240, 440); bar(1232, 200, 1480, 208);
    const page: PageVectors = { pageIndex: 0, width: w / 2, height: h / 2, segments: [], curves: [], fills: [], texts: [], imageCount: 1, raster: { mask, w, h, scale: 2 } };
    const m = modelFromVectors([page], { scaleDenominator: 100 });
    expect(m.floors.map((f) => f.level)).toEqual([1, 2]);
    const left = (f: (typeof m.floors)[number]) => Math.min(...f.walls.flatMap((q) => [q.a.x, q.b.x]));
    expect(Math.abs(left(m.floors[1]) - left(m.floors[0]))).toBeLessThan(1500);
    G.__NO_SCAN_UPPER = true;
    expect(modelFromVectors([page], { scaleDenominator: 100 }).floors.map((f) => f.level)).toEqual([1]);
  });
});
