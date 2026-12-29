/**
 * 図面に描かれた外の土間・段・塀・門柱（parser/exteriorSteps.ts・exteriorFences.ts）のうち、図面だけでは決まらない所を「要確認」に出す。
 * 形と段の数は図面のとおり。高さは平面図に書かれていないので、1 階の床の高さを段の数で割った目安。
 */
import type { BuildingModel } from './types';
import { groundFloorOf } from './basement';
import { hasSlopedGround, slopedStepPlan, type StepPlan } from './stepGround';
import type { UnknownItem } from './readiness';

const m2 = (mm: number) => `${(Math.abs(mm) / 1000).toFixed(2)}m`;
const SOURCE: Record<StepPlan['source'], string> = {
  basement: '地盤の高さは、地下の床の高さから置いた仮の地形（推定）',
  dem: '地盤の高さは、公開されている標高データからの推定',
  input: '地盤の高さは、「敷地と道路の高低差」に入れた値',
};

/** 高低差・地下のある家: 立てた段と、図面の段の数に合わなかった所の理由 */
function slopedText(p: StepPlan): { value: string[]; why: string[]; confidence: number } {
  const value: string[] = [];
  const why: string[] = [];
  let confidence = p.source === 'input' ? 0.6 : 0.45;
  for (const n of p.notes) {
    const at = n.for === 'door' ? '玄関の前' : '窓の前';
    const foot = n.foot === 'road' ? '道路の高さ' : n.foot === 'gl' ? '敷地をならした高さ' : '段の下の地面の高さ';
    const built = n.rise ? `${at}の段 ${n.built} 段（1 段 ${n.rise}mm・高低差 ${m2(n.diff)}）` : `${at}のスロープ（高低差 ${m2(n.diff)}）`;
    if (n.kind === 'drawn') {
      value.push(built);
      why.push(`${at}: 段の数は図面のとおり。足元は${foot}`);
    } else if (n.kind === 'fewer') {
      value.push(built);
      why.push(`${at}: 図面の段は ${n.drawn} 段だが、${foot}までは ${m2(n.diff)} しかなく、上の ${n.built} 段だけ立てた。地面が実際はもっと低いのかもしれない`);
      confidence = Math.min(confidence, 0.35);
    } else if (n.kind === 'more') {
      value.push(built);
      why.push(n.drawn ? `${at}: 図面の段は ${n.drawn} 段だが、${foot}まで ${m2(n.diff)} あり、1 段が高くなりすぎる。足りない ${n.built - n.drawn} 段を標準の踏み面で足した` : `${at}: 上がる段が図面に描かれていないので、標準の踏み段にした。足元は${foot}`);
      confidence = Math.min(confidence, 0.35);
    } else if (n.kind === 'none') {
      value.push(`${at}の段は立てていない`);
      why.push(n.drawn && n.diff ? `${at}: 図面の ${n.drawn} 段と、${foot}までの高低差 ${n.diff < 0 ? '（地面の方が高い）' : m2(n.diff)} が合わない${n.diff > 0 ? `（1 段 ${n.rise}mm になる）` : ''}` : `${at}: 段の足元の高さが決まらない`);
      confidence = 0.3;
    } else {
      value.push('車庫・車路に掛かる段は立てていない');
      why.push('図面の土間か段が、車の出入口や地下の戸・窓の前に重なる');
      confidence = 0.3;
    }
  }
  if (!value.length) value.push(`土間・ポーチの高さ ${Math.round(p.top)}mm`);
  why.push(SOURCE[p.source]);
  return { value: [...new Set(value)], why: [...new Set(why)], confidence };
}

export function exteriorStepUnknowns(model: BuildingModel): UnknownItem[] {
  if ((globalThis as { __NO_EXT_STEPS_UNKNOWN?: boolean }).__NO_EXT_STEPS_UNKNOWN) return [];
  const g = groundFloorOf(model);
  const ext = g?.exterior;
  const steps = ext?.steps ?? [];
  const fences = ext?.fences ?? [];
  const lattices = ext?.lattices ?? [];
  if (!g || (!steps.length && !fences.length && !lattices.length)) return [];
  const value: string[] = [];
  const why: string[] = [];
  let confidence = 0.7;
  const sloped = steps.length ? slopedStepPlan(model) : null;
  if (sloped) {
    const t = slopedText(sloped);
    value.push(...t.value);
    why.push(...t.why);
    confidence = t.confidence;
  } else if (steps.length && hasSlopedGround(model)) {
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
  for (const w of lattices) {
    value.push(`縦格子 桟 ${w.count} 本（高さ ${((w.top ?? w.wall ?? 1800) / 1000).toFixed(1)}m）`);
    why.push(`縦格子の位置・桟の幅・ピッチは平面図のとおり、高さは${w.top ? '立面図の線から' : w.wall ? '並びの壁に合わせた推定' : '標準'}`);
    if (!w.top) confidence = Math.min(confidence, 0.5);
  }
  return [
    {
      key: 'exteriorSteps',
      label: lattices.length ? '外の土間・段・塀・格子の高さ' : '外の土間・段・塀の高さ',
      value: value.join('・'),
      basis: why.join('。'),
      confidence,
      impact: 'mid',
      affects: '玄関まわりの見え方・外構の見積',
      howToFix: sloped ? '段の足元と戸の下の高さを、測量図・外構図で確かめる。地盤の高さは「敷地と道路の高低差」で、床の高さは「方位・高さ」で直すと、段も合わせて変わる' : '外構図・矩計図の高さと見比べて、合っていれば「確認した」を押す。床の高さは読み込みの「方位・高さ」で直すと、段の高さも合わせて変わる',
    },
  ];
}
