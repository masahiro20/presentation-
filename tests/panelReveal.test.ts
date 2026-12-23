import { afterEach, describe, expect, it } from 'vitest';
import { panelRevealShift, passThrough } from '../src/app/panelReveal';

const g = globalThis as { __NO_PANEL_REVEAL?: boolean; __NO_PREVIEW_PASS?: boolean };
afterEach(() => {
  delete g.__NO_PANEL_REVEAL;
  delete g.__NO_PREVIEW_PASS;
});
const view = { left: 0, right: 1060 };
const panel = { left: 768, right: 1048 };

describe('選んだ屋根が、右に浮くパネルに隠れない', () => {
  it('隠れる分だけ図を左へ送る。切り替えを入れると送らない', () => {
    expect(panelRevealShift({ left: 786, right: 838 }, view, panel)).toBe(838 + 16 - 768);
    g.__NO_PANEL_REVEAL = true;
    expect(panelRevealShift({ left: 786, right: 838 }, view, panel)).toBe(0);
  });
  it('隠れていない・パネルが重ならない・画面の外の物では動かさない', () => {
    expect(panelRevealShift({ left: 300, right: 600 }, view, panel)).toBe(0);
    expect(panelRevealShift({ left: 786, right: 838 }, view, { left: 1060, right: 1300 })).toBe(0);
    expect(panelRevealShift({ left: 1100, right: 1200 }, view, panel)).toBe(0);
    expect(panelRevealShift({ left: 786, right: 838 }, view, null)).toBe(0);
  });
  it('大きな屋根では、左の端が切れない所まで', () => {
    expect(panelRevealShift({ left: 60, right: 900 }, view, panel)).toBe(44);
    expect(panelRevealShift({ left: 0, right: 900 }, view, panel)).toBe(0);
  });
});

describe('カーソルに付いてくる下絵が、下の柱のクリックを横取りしない', () => {
  it('下絵の層はクリックを受けない。切り替えを入れると元のまま', () => {
    const got: string[] = [];
    const layer = { setAttribute: (k: string, v: string) => void got.push(`${k}=${v}`) };
    passThrough(layer);
    expect(got).toEqual(['pointer-events=none']);
    g.__NO_PREVIEW_PASS = true;
    passThrough(layer);
    expect(got).toHaveLength(1);
  });
});
