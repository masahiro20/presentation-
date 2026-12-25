import { describe, expect, it } from 'vitest';
import { study, TOWN_READY } from '../src/sunstudy/state';

describe('想定の街並みの出し方', () => {
  it('見た目の確認が済んだので（局長 OK 2026-12-25）、はじめから出ている', () => {
    expect(study.show.town).toBe(TOWN_READY);
    expect(TOWN_READY).toBe(true);
  });
});
