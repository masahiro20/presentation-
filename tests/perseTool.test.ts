import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { perseTool } from '../src/core/toolMode';
import { focusOn } from '../src/core/focusSwitches';
import { showsDeck, showsEstimate, showsVideo } from '../src/app/estimateDoor';
import { applyProject, serializeProject, PROJECT_FORMAT, type ProjectFile } from '../src/app/project';

const g = globalThis as { document?: unknown };
const asPerse = () => (g.document = { querySelector: (q: string) => (q.includes('hl-tool') ? {} : null) });
afterEach(() => { delete g.document; });

describe('パースと日照だけのツール（perse.html）', () => {
  it('perse.html だけが、絞ったツールの印を持つ', () => {
    expect(readFileSync('perse.html', 'utf8')).toContain('name="hl-tool" content="perse"');
    expect(readFileSync('index.html', 'utf8')).not.toContain('hl-tool');
  });
  it('元のツールの既定は変わらない', () => {
    expect([perseTool(), showsDeck(), showsEstimate(), showsVideo(), focusOn('realPlants')]).toEqual([false, true, true, true, false]);
  });
  it('絞ったツールでは、見積・動画・資料を出さず、新しい見え方が初めから入る', () => {
    asPerse();
    expect([perseTool(), showsDeck(), showsEstimate(), showsVideo(), focusOn('realPlants')]).toEqual([true, false, false, false, true]);
  });
  it('隠した画面の内容（見積・資料・図面・コーデ）は、開いて保存しても残る', async () => {
    asPerse();
    const hidden = {
      estimate: { items: [{ id: 'a', qty: 3 }] }, coord: { items: { floor: { decided: 'x' } } }, deck: { off: ['cover'] }, deckFunding: true,
      elevations: [{ dir: 'south', svg: '<svg/>' }], sheets: [{ id: 's1' }], sheetLayout: { a: 1 }, plans: [{ level: 1, svg: '<svg/>' }], revisions: [{ name: '前' }],
    };
    applyProject({ format: PROJECT_FORMAT, name: '事例', model: { floors: [] }, design: {}, site: {}, gallery: [], sun: {}, ...hidden } as unknown as ProjectFile);
    expect(await serializeProject()).toMatchObject(hidden);
  });
});
