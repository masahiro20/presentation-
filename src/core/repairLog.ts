/**
 * 自動で直した所の記録の置き場（docs/specs/auto-repair/spec.md の決まり 2・3）。
 * 3 つのタイミング（図面の読み込み・立面・パース）の直しを、同じ並び（report.autoFixes）に残し、1 件ずつ取り消せるようにする。
 *
 * 立面・パースの担当の使い方:
 *   const snap = snapshotModel(model);          // モデルを変える直しの前に（パースのようにモデルを変えない直しは要らない）
 *   …モデルを直す…
 *   if (確かめて採らない) restoreModel(model, snap);            // 跡を残さず戻す
 *   else recordRepair(model, { id, stage: 'elevation', kind, label, evidence, before, after }, snap);
 *   setRepairLeft(model, 'elevation', left);   // 直さなかった所（そのタイミングのぶんを入れ替える）
 * 直す前に isRepairDeclined(model, id) を見て、設計士が取り消した直しは直し直さない。
 * 「直す→確かめる→悪くならないときだけ採る」を回す共通の道具は core/repairLoop.ts の runRepairLoop。
 */
import type { AutoFix, BuildingModel, Floor, FloorUndo } from './types';
import { REPAIR_STAGE_LABEL, type RepairLeft, type RepairRecord, type RepairStage } from './repair';

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 直す前のモデルの写し（階の中身と、モデル直下の値。report は入れない） */
export interface ModelSnapshot {
  floors: Floor[];
  top: Record<string, unknown>;
}

const TOP_SKIP = new Set(['floors', 'report']);

export function snapshotModel(model: BuildingModel): ModelSnapshot {
  const top: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(model)) if (!TOP_SKIP.has(k)) top[k] = clone(v);
  return { floors: clone(model.floors), top };
}

/** 写しの時点へ、跡を残さず戻す（採らなかった直しを元に戻す） */
export function restoreModel(model: BuildingModel, snap: ModelSnapshot): void {
  model.floors = clone(snap.floors);
  const m = model as unknown as Record<string, unknown>;
  for (const k of Object.keys(m)) if (!TOP_SKIP.has(k) && !(k in snap.top)) delete m[k];
  for (const [k, v] of Object.entries(snap.top)) m[k] = clone(v);
}

const hasId = (v: unknown): v is { id: string } => !!v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string';
const isEntityList = (v: unknown): v is { id: string }[] => Array.isArray(v) && v.length > 0 && v.every(hasId);

/** 写しと今のモデルを比べ、変わった所だけの「変更前」を作る（取り消しに使う） */
export function diffUndo(snap: ModelSnapshot, model: BuildingModel): { undo: FloorUndo[]; undoModel: NonNullable<AutoFix['undoModel']> } {
  const undo: FloorUndo[] = [];
  for (const before of snap.floors) {
    const now = model.floors.find((f) => f.level === before.level);
    if (!now) continue;
    const items: NonNullable<FloorUndo['items']> = [];
    const props: Record<string, unknown> = {};
    const b = before as unknown as Record<string, unknown>;
    const n = now as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(b), ...Object.keys(n)])) {
      if (key === 'level' || same(b[key], n[key])) continue;
      const bl = b[key];
      const nl = n[key];
      if ((isEntityList(bl) || (Array.isArray(bl) && !bl.length)) && (isEntityList(nl) || (Array.isArray(nl) && !nl.length))) {
        const bList = bl as { id: string }[];
        const nList = nl as { id: string }[];
        bList.forEach((e, index) => {
          const cur = nList.find((x) => x.id === e.id);
          if (!cur || !same(cur, e)) items.push({ list: key, id: e.id, index, before: clone(e) });
        });
        for (const e of nList) if (!bList.some((x) => x.id === e.id)) items.push({ list: key, id: e.id, index: -1, before: null });
      } else props[key] = bl === undefined ? null : clone(bl);
    }
    if (items.length || Object.keys(props).length) undo.push({ level: before.level, ...(items.length ? { items } : {}), ...(Object.keys(props).length ? { props } : {}) });
  }
  const undoModel: NonNullable<AutoFix['undoModel']> = [];
  const m = model as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(snap.top), ...Object.keys(m)])) {
    if (TOP_SKIP.has(key) || same(snap.top[key], m[key])) continue;
    undoModel.push(key in snap.top && snap.top[key] !== undefined ? { key, value: clone(snap.top[key]) } : { key, absent: true });
  }
  return { undo, undoModel };
}

/** まだ使っていない id（同じ所をもう一度直したときに、前の記録と区別する） */
function freeId(model: BuildingModel, id: string): string {
  const used = new Set((model.report.autoFixes ?? []).map((f) => f.id));
  if (!used.has(id)) return id;
  let k = 2;
  while (used.has(`${id}#${k}`)) k++;
  return `${id}#${k}`;
}

/**
 * 直した記録を残す（どのタイミングの直しも、この入口から同じ並びへ）。
 * snap = 直す前の写し（snapshotModel）。あれば、今のモデルとの違いを「変更前の形」として持ち、あとで取り消せる。
 * モデルを変えない直し（パースのカメラ）は snap なしで、記録だけ残す。
 */
export function recordRepair(model: BuildingModel, rec: RepairRecord, snap?: ModelSnapshot): AutoFix {
  const d = snap ? diffUndo(snap, model) : { undo: [], undoModel: [] };
  const fx: AutoFix = {
    id: freeId(model, rec.id),
    kind: rec.kind,
    stage: rec.stage,
    ...(rec.level != null ? { level: rec.level } : {}),
    ...(rec.targetId != null ? { targetId: rec.targetId } : {}),
    label: rec.label,
    evidence: rec.evidence,
    before: rec.before,
    after: rec.after,
    ...(rec.effect ? { effect: rec.effect } : {}),
    undo: d.undo,
    ...(d.undoModel.length ? { undoModel: d.undoModel } : {}),
  };
  model.report.autoFixes = [...(model.report.autoFixes ?? []), fx];
  return fx;
}

/** 自動で直した所の一覧（タイミングの無い以前の記録は「図面の読み込み」）。取り消したものも入る（undone） */
export function repairsOf(model: BuildingModel): (AutoFix & { stage: RepairStage })[] {
  return (model.report?.autoFixes ?? []).map((f) => ({ ...f, stage: f.stage ?? 'plan' }));
}

/** 設計士が取り消した直しか（同じモデルの中では、勝手に直し直さない） */
export function isRepairDeclined(model: BuildingModel, id: string): boolean {
  return (model.report?.autoFixes ?? []).some((f) => f.undone && (f.id === id || f.id.startsWith(`${id}#`)));
}

/** 直さなかった・直せなかった所を入れ替える（そのタイミングのぶんだけ） */
export function setRepairLeft(model: BuildingModel, stage: RepairStage, left: RepairLeft[]): void {
  const rest = (model.report.repairLeft ?? []).filter((l) => l.stage !== stage);
  const next = [...rest, ...left];
  if (next.length) model.report.repairLeft = next;
  else delete model.report.repairLeft;
}

export function repairLeftOf(model: BuildingModel): RepairLeft[] {
  return model.report?.repairLeft ?? [];
}

/** 自動で直した内容を 1 件取り消す（その直しが変えた物だけを、変更前に戻す） */
export function undoRepair(model: BuildingModel, id: string): boolean {
  const fx = model.report.autoFixes?.find((f) => f.id === id && !f.undone);
  if (!fx) return false;
  for (const sn of fx.undo ?? []) {
    const f = model.floors.find((x) => x.level === sn.level);
    if (!f) continue;
    const rec = f as unknown as Record<string, unknown>;
    if (sn.stairs) f.stairs = clone(sn.stairs);
    for (const it of sn.items ?? []) {
      const list = ((rec[it.list] as { id: string }[] | undefined) ?? []).slice();
      const at = list.findIndex((x) => x.id === it.id);
      if (it.before == null) {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) list[at] = clone(it.before) as { id: string };
      else list.splice(Math.min(Math.max(it.index, 0), list.length), 0, clone(it.before) as { id: string });
      rec[it.list] = list;
    }
    for (const [k, v] of Object.entries(sn.props ?? {})) {
      if (v === null) delete rec[k];
      else rec[k] = clone(v);
    }
  }
  const m = model as unknown as Record<string, unknown>;
  for (const u of fx.undoModel ?? []) {
    if (u.absent) delete m[u.key];
    else m[u.key] = clone(u.value);
  }
  fx.undone = true;
  return true;
}

/** 設計士に見せる 1 行（どのタイミングの直しか・何を・前と後・金額と面積・根拠） */
export function repairLine(fx: Pick<AutoFix, 'stage' | 'label' | 'before' | 'after' | 'effect' | 'evidence'>): string {
  const ba = fx.before || fx.after ? `（${fx.before} → ${fx.after}）` : '';
  return `【${REPAIR_STAGE_LABEL[fx.stage ?? 'plan']}】${fx.label}${ba}。${fx.effect ? `${fx.effect}。` : ''}根拠: ${fx.evidence.join('／')}`;
}

/** トーストなどに出す短いまとめ（例:「自動で直しました: 図面の読み込み 2 か所・立面・3D 1 か所」）。無ければ空文字 */
export function repairSummary(records: { stage?: RepairStage; undone?: boolean }[]): string {
  const n: Record<RepairStage, number> = { plan: 0, elevation: 0, perspective: 0 };
  for (const r of records) if (!r.undone) n[r.stage ?? 'plan']++;
  const parts = (Object.keys(n) as RepairStage[]).filter((s) => n[s] > 0).map((s) => `${REPAIR_STAGE_LABEL[s]} ${n[s]} か所`);
  return parts.length ? `自動で直しました: ${parts.join('・')}（図面読込の「自動で直した所」で確認・取り消しできます）` : '';
}
