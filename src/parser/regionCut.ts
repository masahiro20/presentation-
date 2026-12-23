/**
 * 区画を線で 2 つに分けられるかの判定（assemble.ts の splitMergedRegions が使う）。
 *
 * 区切りの候補の線は、大きな家で 1 区画に千本を超える。以前は 1 本ごとに区画の全部のセルを塗り広げていたので、
 * 方眼で 1 か所直すたびに、階の作り直しに 6〜8 秒掛かっていた（チケット 53）。
 * 分かれない線は、「A から B への通り道のうち、線に掛からない物が 1 本でも見つかっている」ことで、塗り広げずに分かる。
 * 通り道は塗り広げて B に届いたときに覚える。答え（分かれるか・A 側のセルの数・A 側に入るセル）は前とまったく同じ。
 * globalThis.__NO_REGION_CUT = true で、毎回塗り広げる（元の動き。答えは同じ）。
 */
export const regionCutOff = () => !!(globalThis as { __NO_REGION_CUT?: boolean }).__NO_REGION_CUT;

/** 覚えておく通り道の数（1 セル 32 ビットに、通り道ごとに 1 ビット） */
const MAX_ROUTES = 32;

export class RegionCut {
  /** 塗り広げた回数（テスト用。時間でなく回数で確かめる） */
  static floods = 0;
  private labels: ArrayLike<number> = [];
  private label = 0;
  private start = 0;
  private goal = 0;
  private gen = 0;
  /** そのセルを塗った回（gen と同じなら、今回塗った） */
  private readonly seen: Int32Array;
  private readonly blocked: Int32Array;
  private readonly from: Int32Array;
  private readonly queue: Int32Array;
  /** そのセルを通る通り道（ビット） */
  private readonly routeAt: Uint32Array;
  private routes = 0;

  constructor(
    private readonly w: number,
    h: number,
  ) {
    const n = w * h;
    this.seen = new Int32Array(n);
    this.blocked = new Int32Array(n);
    this.from = new Int32Array(n);
    this.queue = new Int32Array(n);
    this.routeAt = new Uint32Array(n);
  }

  /** 区画 label の中の 2 点（start = A、goal = B）について調べ始める */
  begin(labels: ArrayLike<number>, label: number, start: number, goal: number) {
    this.labels = labels;
    this.label = label;
    this.start = start;
    this.goal = goal;
    this.routeAt.fill(0);
    this.routes = 0;
  }

  /** cells を壁にしたとき、A の側に残るセルの数。B と分かれない・線が A か B の上に乗るときは null */
  sideOf(cells: readonly number[]): number | null {
    let hit = 0;
    for (const c of cells) {
      if (c === this.start || c === this.goal) return null;
      hit |= this.routeAt[c];
    }
    // 線に掛からない通り道がある: B に届く
    const all = this.routes >= 32 ? 0xffffffff : 2 ** this.routes - 1;
    if ((~hit & all) !== 0 && !regionCutOff()) return null;
    return this.flood(cells);
  }

  /** 直前の sideOf で、A の側に入ったセルか */
  inSide(i: number): boolean {
    return this.seen[i] === this.gen;
  }

  private flood(cells: readonly number[]): number | null {
    RegionCut.floods++;
    const g = ++this.gen;
    const { labels, label, w, seen, blocked, from, queue, goal } = this;
    const n = seen.length;
    for (const c of cells) blocked[c] = g;
    let head = 0;
    let tail = 0;
    queue[tail++] = this.start;
    seen[this.start] = g;
    from[this.start] = -1;
    while (head < tail) {
      const i = queue[head++];
      if (i === goal) {
        this.remember();
        return null;
      }
      const x = i % w;
      for (let d = 0; d < 4; d++) {
        const j = d === 0 ? (x > 0 ? i - 1 : -1) : d === 1 ? (x < w - 1 ? i + 1 : -1) : d === 2 ? i - w : i + w;
        if (j < 0 || j >= n || seen[j] === g || labels[j] !== label || blocked[j] === g) continue;
        seen[j] = g;
        from[j] = i;
        queue[tail++] = j;
      }
    }
    return tail;
  }

  /** いま B に届いた通り道を覚える */
  private remember() {
    if (this.routes >= MAX_ROUTES) return;
    const bit = 2 ** this.routes++;
    for (let i = this.goal; i >= 0; i = this.from[i]) this.routeAt[i] |= bit;
  }
}
