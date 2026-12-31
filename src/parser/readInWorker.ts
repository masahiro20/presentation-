/** 平面図の読み取りを裏の働き手（readWorker.ts）に頼む。読み終えたら働き手は片づける（使った場所を残さない） */
import type { BuildingModel } from '../core/types';
import { focusState } from '../core/focusSwitches';
import { assetBase, type PlanInput, type ReadOptions } from './readHere';
import type { ReadReply, ReadRequest } from './readWorker';

/** 読み取りの入・切と、覚えた家具記号。働き手は別の場所で動くので、渡さないと画面の側と違う読み方になる */
export function readingGlobals(from: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(from)) if (/^__(NO_[A-Z0-9_]+|READ|symbolDict|noLongClosers|ROOF_SHORT_SLEEVE|DETAIL_FORCE)$/.test(k)) out[k] = from[k];
  return out;
}

export function readInWorker(data: PlanInput, { onProgress, ...opts }: ReadOptions): Promise<BuildingModel> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL('./readWorker.ts', import.meta.url), { type: 'module' });
    const end = (act: () => void) => {
      w.terminate();
      act();
    };
    w.onerror = (e) => end(() => fail(new Error(e.message || '裏の働き手を始められません')));
    w.onmessageerror = () => end(() => fail(new Error('裏の働き手の答えを受け取れません')));
    w.onmessage = (e: MessageEvent<ReadReply>) => {
      const r = e.data;
      if ('progress' in r) onProgress?.(...r.progress);
      else if ('model' in r) end(() => done(r.model));
      else if ('error' in r) end(() => fail(new Error(r.error)));
    };
    const req: ReadRequest = { data, opts, base: assetBase(), globals: { ...readingGlobals(), __FOCUS: focusState() } };
    try {
      w.postMessage(req);
    } catch (e) {
      end(() => fail(e as Error));
    }
  });
}
