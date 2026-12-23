/**
 * 描画の側（GPU。無い機械では別の処理線のソフト描画）に頼んだ仕事が終わったかを、待たずに確かめる印。
 *
 * 描画の側に仕事が溜まっているときに答えの要る命令（プログラムの確かめ・画面への反映）を出すと、終わるまで画面全体が止まる。
 * 頼んだら印を付けて返し、次のコマで見に行けば、その間もボタンは押せる（チケット 53）。
 */
export interface FenceGL {
  readonly SYNC_GPU_COMMANDS_COMPLETE: number;
  readonly SYNC_STATUS: number;
  readonly SIGNALED: number;
  fenceSync(condition: number, flags: number): WebGLSync | null;
  getSyncParameter(sync: WebGLSync, pname: number): unknown;
  deleteSync(sync: WebGLSync | null): void;
  flush(): void;
}

/** 印の返事がいつまでも来ない環境でも先へ進む (ms) */
export const FENCE_LIMIT = 60000;

export class GlFence {
  private sync: WebGLSync | null = null;
  private since = 0;

  constructor(private readonly gl: FenceGL) {}

  /** ここまでに頼んだ仕事の終わりに印を付ける */
  set(now = performance.now()) {
    this.clear();
    this.sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    this.gl.flush();
    this.since = now;
  }

  clear() {
    if (this.sync) this.gl.deleteSync(this.sync);
    this.sync = null;
  }

  /** 終わったか（印が無ければ、待つ物は無い） */
  done(now = performance.now()): boolean {
    if (!this.sync) return true;
    if (this.gl.getSyncParameter(this.sync, this.gl.SYNC_STATUS) !== this.gl.SIGNALED && now - this.since < FENCE_LIMIT) return false;
    this.clear();
    return true;
  }
}
