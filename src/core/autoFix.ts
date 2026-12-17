/**
 * 読み取りの直後に、根拠が十分な誤認識だけを自動で直す（修正方式 A）。
 * いまは「成り立たない所を自動で直す仕組み」（docs/specs/auto-repair/spec.md）の、図面の読み込みのタイミングの入口:
 *   直す中身 = parser/planRepair.ts（階段の A 判定・建具と壁の位置・重なり・高さ・戸の無い部屋）
 *   回し方   = core/repairLoop.ts（直す → 同じ点検で確かめる → 悪くならないときだけ採る）
 *   記録     = core/repairLog.ts（report.autoFixes に変更前の形と一緒に残すので、保存したあとでも 1 件ずつ取り消せる）
 * B（候補が複数）・C（情報が足りない）は直さず、理由つきで report.repairLeft に残す。
 */
import type { AutoFix, BuildingModel } from './types';
import { repairPlan } from '../parser/planRepair';
import { undoRepair } from './repairLog';

export function autoFixModel(model: BuildingModel): AutoFix[] {
  return repairPlan(model).done;
}

/** 自動で直した内容を取り消す（その直しが変えた所だけを修正前に戻す。以前の保存データの階段の直しも同じ） */
export function undoAutoFix(model: BuildingModel, id: string): boolean {
  return undoRepair(model, id);
}
