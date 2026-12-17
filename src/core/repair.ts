/**
 * 成り立たない所を自動で直す仕組みの、共通の記録（docs/specs/auto-repair/spec.md）。
 * 平面図を読み込んだとき（plan）・立面を起こしたとき（elevation）・パースに立ち上げるとき（perspective）の
 * 3 つのタイミングで、同じ形で「何を直したか」「何を直さなかったか」を残す。
 */
export type RepairStage = 'plan' | 'elevation' | 'perspective';

/** 自動で直した所（設計士に見せ、取り消せるようにする） */
export interface RepairRecord {
  id: string;
  stage: RepairStage;
  /** 直しの種類（例: 'stair', 'opening-into-wall', 'wall-gap', 'roof-hole', 'shot-camera'） */
  kind: string;
  level?: number;
  targetId?: string;
  /** 設計士に見せる一文（何を直したか） */
  label: string;
  /** 根拠 */
  evidence: string[];
  before: string;
  after: string;
  /** 金額・面積が変わる直しの、前と後（例: '延床 変わらず・概算 1,234.5 → 1,236.0 万円'）。変わらなければ無い */
  effect?: string;
  undone?: boolean;
}

/** 直さなかった・直せなかった所（要確認に出す） */
export interface RepairLeft {
  stage: RepairStage;
  kind: string;
  level?: number;
  targetId?: string;
  label: string;
  /** なぜ自動で直さなかったか */
  reason: string;
  /** もとになった点検の指摘の id（buildCheck・woodCheck の id。画面で同じ指摘の行に理由を添えるのに使う） */
  issueId?: string;
}

export const REPAIR_STAGE_LABEL: Record<RepairStage, string> = { plan: '図面の読み込み', elevation: '立面・3D', perspective: 'パース' };

/** 直す→確かめるの繰り返しの上限（直しが別の問題を作って行き来するのを防ぐ） */
export const REPAIR_MAX_ROUNDS = 3;
