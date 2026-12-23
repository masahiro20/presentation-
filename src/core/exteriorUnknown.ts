/**
 * 図面に描かれた外の土間・段・塀・門柱（parser/exteriorSteps.ts・exteriorFences.ts）のうち、図面だけでは決まらない所を「要確認」に出す。
 * 形と段の数は図面のとおり。高さは平面図に書かれていないので、1 階の床の高さを段の数で割った目安。
 */
import type { BuildingModel } from './types';
import { groundFloorOf } from './basement';
import type { UnknownItem } from './readiness';

export function exteriorStepUnknowns(model: BuildingModel): UnknownItem[] {
  if ((globalThis as { __NO_EXT_STEPS_UNKNOWN?: boolean }).__NO_EXT_STEPS_UNKNOWN) return [];
  const g = groundFloorOf(model);
  const ext = g?.exterior;
  const steps = ext?.steps ?? [];
  const fences = ext?.fences ?? [];
  if (!g || (!steps.length && !fences.length)) return [];
  const value: string[] = [];
  const why: string[] = [];
  let confidence = 0.7;
  if (steps.length && (model.floors.some((f) => f.level < 1) || model.siteLevels?.terrain?.points.length)) {
    value.push('ポーチの段は標準の形');
    why.push('図面に土間・段の線があるが、地盤に高低差のある家なので、どの高さから上がるかが決まらない');
    confidence = 0.4;
  } else if (steps.length) {
    const H = Math.max(0, g.elevation - 30);
    const n = Math.max(0, ...steps.filter((s) => s.kind === 'tread').map((s) => s.of ?? 0));
    if (n) {
      const rise = Math.round(H / (n + 1));
      value.push(`土間・ポーチの高さ ${Math.round(H)}mm・段 ${n + 1} 段（1 段 ${rise}mm）`);
      why.push('段の数は図面の線、高さは 1 階の床の高さを段の数で割った目安');
      if (rise < 100 || rise > 220) {
        why.push(rise < 100 ? '1 段が低すぎるので、床の高さか土間の高さが図面と違うかもしれない' : '1 段が高すぎるので、図面に描かれていない段があるかもしれない');
        confidence = 0.45;
      }
    } else value.push(`土間・ポーチの高さ ${Math.round(H)}mm`);
    if (steps.some((s) => s.stepless)) {
      value.push(`段の線が無い土間 ${steps.filter((s) => s.stepless).length} か所（標準の踏み段）`);
      why.push('地面から土間へ上がる段が図面に描かれていない');
      confidence = Math.min(confidence, 0.5);
    }
    if (steps.some((s) => s.kind === 'ramp')) why.push('スロープは文字と囲いから。勾配は書かれていない');
  }
  if (fences.length) {
    const p = fences.filter((f) => f.kind === 'post').length;
    const w = fences.length - p;
    value.push([w ? `塀 ${w} 枚（高さ 1.6m）` : '', p ? `門柱 ${p} 本（高さ 1.4m）` : ''].filter(Boolean).join('・'));
    why.push('塀・門柱の位置と長さは図面のとおり、高さは標準');
  }
  return [
    {
      key: 'exteriorSteps',
      label: '外の土間・段・塀の高さ',
      value: value.join('・'),
      basis: why.join('。'),
      confidence,
      impact: 'mid',
      affects: '玄関まわりの見え方・外構の見積',
      howToFix: '外構図・矩計図の高さと見比べて、合っていれば「確認した」を押す。床の高さは読み込みの「方位・高さ」で直すと、段の高さも合わせて変わる',
    },
  ];
}
