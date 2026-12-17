/**
 * 「見つける → 直す → 同じ点検で確かめる → 悪くならないときだけ採る → 記録を残す」を回す共通の道具
 * （docs/specs/auto-repair/spec.md の決まり 1〜4）。どのタイミング（図面の読み込み・立面・パース）でも同じ回し方をする。
 *
 *  - 直しの案（RepairProposal）は 1 件ずつ試す。直したあと (a) その問題が消えた（solved）(b) ほかの数字がどれも悪くなっていない
 *    （measure → worse）のときだけ採り、変更前の形と一緒に記録する（recordRepair）。
 *  - 採らなかった直しは、跡を残さず元に戻し（restoreModel）、理由つきで「直さなかった所」に出す。
 *  - 設計士が取り消した直し（同じ id）は、同じモデルの中では出し直さない。
 *  - 直す → 確かめるは REPAIR_MAX_ROUNDS 回まで。採れる直しが無くなったら止める（直しが別の問題を作って行き来するのを防ぐ）。
 *  - globalThis.__NO_AUTOFIX が立っていれば何もしない。
 */
import type { AutoFix, BuildingModel } from './types';
import { REPAIR_MAX_ROUNDS, type RepairLeft, type RepairStage } from './repair';
import { isRepairDeclined, recordRepair, restoreModel, setRepairLeft, snapshotModel } from './repairLog';

/** 直しの案 1 件（根拠が十分なものだけを案にする。候補が複数・情報不足は left に出す） */
export interface RepairProposal {
  /** 同じ所の同じ直しに同じ id（取り消したものを直し直さないために使う） */
  id: string;
  kind: string;
  level?: number;
  targetId?: string;
  label: string;
  evidence: string[];
  before: string;
  after: string;
  /** もとになった点検の指摘の id */
  issueId?: string;
  /** モデルを直す */
  apply(model: BuildingModel): void;
  /** 直したあと、同じ点検でその問題が消えたか */
  solved(model: BuildingModel): boolean;
}

export interface RepairLoopOptions<S> {
  /** 今のモデルを点検して、直しの案と、直さない所（理由つき）を出す */
  propose(model: BuildingModel, round: number): { proposals: RepairProposal[]; left: RepairLeft[] };
  /** 直す前と後で比べる数字を測る */
  measure(model: BuildingModel): S;
  /** 悪くなった数字があれば、その説明（採らない理由）。無ければ null */
  worse(before: S, after: S): string | null;
  /** 金額・面積が変わる直しの、前と後の一文（変わらなければ undefined） */
  effect?(before: BuildingModel, after: BuildingModel): string | undefined;
  maxRounds?: number;
}

export interface RepairLoopResult {
  done: AutoFix[];
  left: RepairLeft[];
  rounds: number;
}

const noAutoFix = () => !!(globalThis as { __NO_AUTOFIX?: boolean }).__NO_AUTOFIX;

export function runRepairLoop<S>(model: BuildingModel, stage: RepairStage, opts: RepairLoopOptions<S>): RepairLoopResult {
  const done: AutoFix[] = [];
  if (noAutoFix()) return { done, left: [], rounds: 0 };
  const maxRounds = opts.maxRounds ?? REPAIR_MAX_ROUNDS;
  const rejected = new Map<string, RepairLeft>();
  const adopted = new Set<string>();
  const usable = (p: RepairProposal) => !rejected.has(p.id) && !adopted.has(p.id) && !isRepairDeclined(model, p.id);
  let stats = opts.measure(model);
  let rounds = 0;
  while (rounds < maxRounds) {
    const proposals = opts.propose(model, rounds).proposals.filter(usable);
    if (!proposals.length) break;
    rounds++;
    let adoptedNow = 0;
    for (const p of proposals) {
      // 同じ回の前の直しで、もう要らなくなった・形が変わった案は、次の回の点検で出し直す
      const snap = snapshotModel(model);
      const toLeft = (reason: string) => rejected.set(p.id, { stage, kind: p.kind, ...(p.level != null ? { level: p.level } : {}), ...(p.targetId ? { targetId: p.targetId } : {}), label: p.label, reason, ...(p.issueId ? { issueId: p.issueId } : {}) });
      let reason: string | null = null;
      let after = stats;
      try {
        p.apply(model);
        if (!p.solved(model)) reason = '直しても、同じ点検でその問題が消えませんでした';
        else {
          after = opts.measure(model);
          const w = opts.worse(stats, after);
          if (w) reason = `直すと、ほかの数字が悪くなります（${w}）`;
        }
      } catch (e) {
        reason = `直しの途中で失敗しました（${(e as Error).message}）`;
      }
      if (reason) {
        restoreModel(model, snap);
        toLeft(reason);
        continue;
      }
      let effect: string | undefined;
      try {
        effect = opts.effect?.({ ...model, floors: snap.floors, ...snap.top } as BuildingModel, model);
      } catch {
        effect = undefined;
      }
      done.push(recordRepair(model, { id: p.id, stage, kind: p.kind, level: p.level, targetId: p.targetId, label: p.label, evidence: p.evidence, before: p.before, after: p.after, ...(effect ? { effect } : {}) }, snap));
      adopted.add(p.id);
      stats = after;
      adoptedNow++;
    }
    if (!adoptedNow) break;
  }
  // 残った所: 最後の点検で「直さない」とした所・採らなかった直し・回数の上限で残った案
  const last = opts.propose(model, rounds);
  const left: RepairLeft[] = [...last.left, ...rejected.values()];
  for (const p of last.proposals) {
    if (rejected.has(p.id)) continue;
    if (isRepairDeclined(model, p.id)) continue; // 設計士が取り消した直し: ふつうの点検の指摘として出るので、ここには並べない
    left.push({ stage, kind: p.kind, ...(p.level != null ? { level: p.level } : {}), ...(p.targetId ? { targetId: p.targetId } : {}), label: p.label, reason: `直す→確かめるを ${maxRounds} 回繰り返しても残りました`, ...(p.issueId ? { issueId: p.issueId } : {}) });
  }
  setRepairLeft(model, stage, left);
  return { done, left, rounds };
}
