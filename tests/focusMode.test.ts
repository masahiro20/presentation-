// 見積・動画を画面から外すスイッチ（focusMode）: 切なら今までと同じ、入なら入口もコードの読み込みも無くす。データは残す
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { estimateSteps, estimateSummary, showsEstimate, showsVideo } from '../src/app/estimateDoor';

const set = (v?: Record<string, boolean>) => ((globalThis as { __FOCUS?: unknown }).__FOCUS = v);
afterEach(() => set(undefined));

describe('見積・動画を隠すスイッチ', () => {
  it('入のときは見積のステップを出さず、概算は null（金額の欄が出ない）', async () => {
    set({ focusMode: true });
    expect(await estimateSteps()).toEqual([]);
    expect(showsEstimate()).toBe(false);
    expect(showsVideo()).toBe(false);
    expect(estimateSummary()).toBeNull();
  });

  it('画面のコードは、見積・動画の素材・コーデを起動時に読み込まない（入口の estimateDoor を通す）', () => {
    const root = path.join(__dirname, '..', 'src');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    const bad: string[] = [];
    for (const f of files) {
      if (/coordStep\.ts$|estimateStep\.ts$/.test(f)) continue; // 自分も、使うときだけ読み込まれる
      const src = readFileSync(path.join(root, f), 'utf8');
      for (const m of src.matchAll(/^import (?!type )[^;]*from '[^']*\/(estimateStep|coordStep|roomTour)';/gm)) bad.push(`${f}: ${m[1]}`);
    }
    expect(bad).toEqual([]);
  });

  it('入でも、資金計画のページを入れる印を書き換えない（切ると元に戻る）', () => {
    const src = readFileSync(path.join(__dirname, '../src/app/steps/presentStep.ts'), 'utf8');
    expect(src).toContain('state.deckFunding && showsEstimate()');
    expect([...src.matchAll(/state\.deckFunding = /g)].length).toBe(1);
  });
});
