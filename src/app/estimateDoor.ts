/**
 * 見積・資金計画の入口。見積のコード（単価表・内訳・画面）は、使うときだけ読み込む。
 *
 * スイッチ focusMode を入れると、見積の画面・ヘッダーの概算・資料の資金計画のページを出さず、コードも起動時に読み込まない。
 * 入力済みの内容（state.estimate・資金計画のページを入れる印）は、保存データにそのまま残る。切れば元の画面に戻る。
 */
import { focusOn } from '../core/focusSwitches';
import { perseTool } from '../core/toolMode';
import type { Step } from './app';

type Estimate = typeof import('./steps/estimateStep');
let loaded: Estimate | null = null;

/** 見積・動画を画面に出すか */
export const showsEstimate = () => !focusOn('focusMode') && !perseTool();
export const showsVideo = () => !focusOn('focusMode') && !perseTool();
/** 図面シート・提案資料の画面を出すか（パースと日照だけのツールでは出さない） */
export const showsDeck = () => !perseTool();

/** 起動時に 1 度呼ぶ。出すときだけコードを読み込んで、見積のステップを返す */
export async function estimateSteps(): Promise<Step[]> {
  if (!showsEstimate()) return [];
  loaded = await import('./steps/estimateStep');
  return [loaded.estimateStep];
}

/** 概算。見積を隠しているときは null（金額を出す所は、null なら欄ごと出さない） */
export const estimateSummary: Estimate['estimateSummary'] = () => loaded?.estimateSummary() ?? null;
export const estimateCosts: Estimate['estimateCosts'] = () => loaded?.estimateCosts() ?? null;
export const finishDeltas: Estimate['finishDeltas'] = (catId) => loaded?.finishDeltas(catId) ?? {};
