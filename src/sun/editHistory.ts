/** 取り消し・やり直しの記録（建物の配置）。1 つの操作を「戻す」「もう一度する」の組で持つ */
export interface EditCommand {
  /** 画面に出す名前（「想定の家を動かす」） */
  label: string;
  undo: () => void;
  redo: () => void;
  /** 続けて押した矢印キーなどを 1 つにまとめる鍵。同じ鍵が mergeMs 以内に続けば 1 回の取り消しで戻る */
  merge?: string;
}

export class EditHistory {
  private done: (EditCommand & { at: number; seq: number })[] = [];
  private undone: (EditCommand & { at: number; seq: number })[] = [];
  private busy = false;
  private readonly listeners = new Set<() => void>();
  /** ほかの記録（地図の敷地の輪郭）と新しい順を比べるための通し番号 */
  private static seq = 0;
  static nextSeq(): number {
    return ++EditHistory.seq;
  }

  constructor(
    private readonly limit = 100,
    private readonly mergeMs = 900,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** 終わった操作を記録する。取り消し・やり直しの最中に起きた変更は記録しない */
  push(c: EditCommand): void {
    if (this.busy) return;
    const at = this.now();
    const last = this.done[this.done.length - 1];
    if (c.merge && last && last.merge === c.merge && at - last.at <= this.mergeMs && !this.undone.length) {
      last.redo = c.redo;
      last.at = at;
      last.seq = EditHistory.nextSeq();
    } else {
      this.done.push({ ...c, at, seq: EditHistory.nextSeq() });
      if (this.done.length > this.limit) this.done.shift();
      this.undone = [];
    }
    this.changed();
  }

  /** 取り消す。戻り値: 取り消した操作の名前（無ければ null） */
  undo(): string | null {
    return this.step(this.done, this.undone, 'undo');
  }

  redo(): string | null {
    return this.step(this.undone, this.done, 'redo');
  }

  private step(from: (EditCommand & { at: number; seq: number })[], to: (EditCommand & { at: number; seq: number })[], dir: 'undo' | 'redo'): string | null {
    if (this.busy) return null;
    const c = from.pop();
    if (!c) return null;
    this.busy = true;
    try {
      c[dir]();
    } finally {
      this.busy = false;
    }
    // 戻した後の操作とまとめない
    to.push({ ...c, at: -Infinity });
    this.changed();
    return c.label;
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }
  get canRedo(): boolean {
    return this.undone.length > 0;
  }
  /** 次に取り消す・やり直す操作の通し番号（無ければ null） */
  get undoSeq(): number | null {
    return this.done[this.done.length - 1]?.seq ?? null;
  }
  get redoSeq(): number | null {
    return this.undone[this.undone.length - 1]?.seq ?? null;
  }
  get undoLabel(): string | null {
    return this.done[this.done.length - 1]?.label ?? null;
  }
  get redoLabel(): string | null {
    return this.undone[this.undone.length - 1]?.label ?? null;
  }

  /** 位置の基準が変わった（建設地を変えた・別の案件を開いた）: 前の記録は使えない */
  clear(): void {
    if (!this.done.length && !this.undone.length) return;
    this.done = [];
    this.undone = [];
    this.changed();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const f of [...this.listeners]) f();
  }
}

/** 全部の控えを取れる置き場（想定の家の一覧） */
export interface SnapshotStore {
  snapshot: () => unknown;
  restore: (s: unknown) => void;
}

/** 置き場を変える操作を、前後の控えで記録する（変わらなければ記録しない） */
export function recordEdit<T>(hist: EditHistory, store: SnapshotStore, label: string, fn: () => T, merge?: string): T {
  const before = store.snapshot();
  const r = fn();
  const after = store.snapshot();
  if (JSON.stringify(before) !== JSON.stringify(after)) hist.push({ label, merge, undo: () => store.restore(before), redo: () => store.restore(after) });
  return r;
}
