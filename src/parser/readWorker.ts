/** 平面図の PDF を読む裏の働き手。画面を止めずに、readHere.ts の同じ読み方で読む */
import { missing } from './workerDocument';
import type { BuildingModel } from '../core/types';
import { readPlanHere, setAssetBase, type PlanInput, type ReadOptions } from './readHere';

/** 働き手への頼みごと。globals = 画面の側のスイッチと、覚えた家具記号（同じ条件で読むため） */
export interface ReadRequest {
  data: PlanInput;
  opts: Omit<ReadOptions, 'onProgress'>;
  base: string;
  globals: Record<string, unknown>;
}
export type ReadReply = { progress: [string, number] } | { model: BuildingModel } | { error: string };

const reply = (r: ReadReply) => (postMessage as (m: unknown) => void)(r);

addEventListener('message', async (e: MessageEvent<ReadRequest>) => {
  // pdf.js の内側の知らせと混ざらないよう、頼みごとの形をしたものだけを受ける
  if (!e.data?.globals) return;
  try {
    Object.assign(globalThis, e.data.globals);
    setAssetBase(e.data.base);
    const model = await readPlanHere(e.data.data, { ...e.data.opts, onProgress: (msg, r) => reply({ progress: [msg, r] }) });
    reply(missing.length ? { error: `画面の部品が要る図面でした（${missing[0]}）` } : { model });
  } catch (err) {
    reply({ error: String((err as Error)?.message ?? err) });
  }
});
