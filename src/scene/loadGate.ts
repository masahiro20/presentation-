/**
 * 後から届く部品（実物の 3D モデルの椅子・照明、実写の素材）の、読み込みの待ち合わせ。
 *
 * 3D は部品が届く前から見せるので、開いてすぐ書き出すと、椅子が 1 脚無い・壁が単色のままの絵がお客様に渡っていた。
 * 書き出す前に settle() を待つ。失敗したらすぐ、終わらなければ limitMs だけ待って、そろっている物だけで撮る。
 *
 * 上限は「読み込みを始めてから」ではなく「実際に待った時間」で数える。描画の重い端末では、開いた直後に画面の処理が数十秒ふさがり、
 * 始めてからの時間で数えると、届いた部品を受け取る前に期限が切れて、椅子の無い絵になった。
 * 待った時間は部品ごとに覚えるので、カットを続けて何枚書き出しても、届かない部品を待つのは最初の 1 回だけ。
 * globalThis.__NO_LOAD_GATE = true で待たない（以前のまま）
 */
export const LOAD_LIMIT_MS = 12000;
/** 待つ時間を数える刻み。画面の処理がふさがっている間は進まない */
const TICK_MS = 250;
/** ふさがっている時間も含めた、1 回の待ちの上限（少なくとも 8 刻みは待ったうえで） */
const WALL_LIMIT_MS = 60000;

export class LoadGate {
  /** 読み込み中のものと、あと何 ms 待てるか */
  private jobs = new Map<Promise<unknown>, { left: number }>();
  constructor(private limitMs = LOAD_LIMIT_MS) {}

  /** 読み込みを 1 つ覚える（渡したものをそのまま返す） */
  track<T>(p: Promise<T>): Promise<T> {
    const done: Promise<unknown> = p.then(
      () => this.jobs.delete(done),
      () => this.jobs.delete(done),
    );
    this.jobs.set(done, { left: this.limitMs });
    return p;
  }

  private live() {
    return [...this.jobs].filter(([, j]) => j.left > 0);
  }

  /** 今すぐ撮ってよいか（待つ物が無い、または待つ時間を使い切った） */
  get open(): boolean {
    return !!(globalThis as { __NO_LOAD_GATE?: boolean }).__NO_LOAD_GATE || !this.live().length;
  }

  /** 全部そろうまで待つ。待つ間に始まった読み込みも待つ。全部そろったら true、待つ時間を使い切ったら false */
  async settle(): Promise<boolean> {
    const t0 = Date.now();
    for (let n = 0; !this.open; n++) {
      const live = this.live();
      if (n >= 8 && Date.now() - t0 > WALL_LIMIT_MS) {
        for (const [, j] of live) j.left = 0;
        break;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<boolean>((r) => (timer = setTimeout(() => r(true), TICK_MS)));
      const waited = await Promise.race([Promise.all(live.map(([p]) => p)).then(() => false), tick]);
      clearTimeout(timer);
      if (waited) for (const [, j] of live) j.left -= TICK_MS;
    }
    return this.jobs.size === 0;
  }
}
