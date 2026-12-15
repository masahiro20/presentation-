// 提案資料の下絵（captureDraft）: お客様に渡る絵に、社内向けの札（読み取りの注記・設計の作業メモ）を写さない。
//  - 輪切り・断面のカットを撮る間は、室名・メモの札を消す。撮り終えたら、設計士が見ていた表示に戻す（描くのに失敗しても戻す）
//  - 3D 間取り図は室名の札が要るので消さない。内観・外観のカットは札に触らない
// 描く所（renderStudio）は WebGL が要るので、ここでは差し替えて、札の出し入れの順だけを確かめる
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Shot } from '../src/scene/shots';
import type { StepCtx } from '../src/app/app';

const renderStudio = vi.hoisted(() => vi.fn());
vi.mock('../src/scene/studio', () => ({ renderStudio }));

import { captureDraft } from '../src/app/draftCapture';
import { state } from '../src/app/state';

/** 札の出し入れと、カットを当てた時点・描いた時点の札の状態を記録する、画面の代わり */
function fakeViewer(labelsShown: boolean) {
  const log: string[] = [];
  let shown = labelsShown;
  const viewer = {
    design: { timeOfDay: 'day' },
    roomLabelsShown: () => shown,
    setRoomLabels: (on: boolean) => {
      shown = on;
      log.push(`札:${on ? '出す' : '消す'}`);
    },
    applyShot: (s: Shot) => log.push(`当てる:${s.id}:${shown ? '札あり' : '札なし'}`),
  };
  renderStudio.mockImplementation(async () => {
    log.push(`描く:${shown ? '札あり' : '札なし'}`);
    return 'data:image/png;base64,AAAA';
  });
  return { log, ctx: { app: { viewer } } as unknown as StepCtx, shown: () => shown };
}

const shot = (id: string, extra: Partial<Shot> = {}): Shot => ({ id, kind: 'exterior', title: id, caption: '', view: {} as Shot['view'], sunDir: null, ...extra }) as Shot;

describe('下絵を撮るときの札', () => {
  beforeEach(() => {
    state.gallery.length = 0;
    renderStudio.mockReset();
  });

  it('輪切りのカット: 札を消してから当てて描き、撮り終えたら元の表示（札あり）に戻す', async () => {
    const f = fakeViewer(true);
    await captureDraft(f.ctx, shot('cut-1', { kind: 'cutaway', cutaway: 1 } as Partial<Shot>));
    expect(f.log).toEqual(['札:消す', '当てる:cut-1:札なし', '描く:札なし', '札:出す']);
    expect(f.shown()).toBe(true);
    expect(state.gallery.map((g) => g.shotId)).toEqual(['cut-1']);
  });

  it('断面のカットも同じ。もともと札を消していたなら、出し入れしない', async () => {
    const on = fakeViewer(true);
    await captureDraft(on.ctx, shot('sec', { kind: 'section', section: { nx: 1, nz: 0, d: 0 } }));
    expect(on.log).toEqual(['札:消す', '当てる:sec:札なし', '描く:札なし', '札:出す']);
    const off = fakeViewer(false);
    await captureDraft(off.ctx, shot('sec', { kind: 'section', section: { nx: 1, nz: 0, d: 0 } }));
    expect(off.log).toEqual(['札:消す', '当てる:sec:札なし', '描く:札なし']);
    expect(off.shown()).toBe(false);
  });

  it('3D 間取り図は室名の札を残す。内観・外観のカットは札に触らない', async () => {
    const plan = fakeViewer(true);
    await captureDraft(plan.ctx, shot('plan-1', { kind: 'cutaway', cutaway: 1, plan: true } as unknown as Partial<Shot>));
    expect(plan.log).toEqual(['当てる:plan-1:札あり', '描く:札あり']);
    const inside = fakeViewer(true);
    await captureDraft(inside.ctx, shot('int-ldk', { kind: 'interior' }));
    expect(inside.log).toEqual(['当てる:int-ldk:札あり', '描く:札あり']);
  });

  it('描くのに失敗しても、札は元に戻す', async () => {
    const f = fakeViewer(true);
    renderStudio.mockImplementation(async () => {
      throw new Error('描けない');
    });
    await expect(captureDraft(f.ctx, shot('cut-1', { kind: 'cutaway', cutaway: 1 } as Partial<Shot>))).rejects.toThrow('描けない');
    expect(f.shown()).toBe(true);
    expect(state.gallery.length).toBe(0);
  });
});
