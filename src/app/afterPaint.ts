/**
 * 押した反応を先に画面に出してから、重い処理（3D の作り直し）を 1 回だけ行う。
 *
 * 以前はボタンの中でそのまま作り直していたので、終わるまで「押した印」も出ず、画面が固まったように見えた。
 * 続けて押したときは、まだ始まっていない分をまとめ、最後の選択だけを反映する。
 */
export interface AfterPaint {
  /** 次に画面が描かれた後で行う（予約が残っていれば 1 回にまとめる） */
  request(): void;
  /** 予約が残っていれば、いますぐ行う（画面を離れる・書き出す前） */
  flush(): void;
  /** 予約が残っているか */
  readonly pending: boolean;
}

/** 画面が 1 回描かれた後に呼ぶ。裏のタブでは描画が来ないので、200ms たったら進める */
function nextPaint(fn: () => void): void {
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    window.clearTimeout(limit);
    fn();
  };
  const limit = window.setTimeout(go, 200);
  // rAF は描く直前に呼ばれるので、そこからさらに 1 回タイマーへ回す（描いた後になる）
  requestAnimationFrame(() => window.setTimeout(go, 0));
}

export function afterPaint(run: () => void, schedule: (fn: () => void) => void = nextPaint): AfterPaint {
  let pending = false;
  let gen = 0;
  const flush = () => {
    if (!pending) return;
    pending = false;
    gen++;
    run();
  };
  return {
    request() {
      if (pending) return;
      pending = true;
      const mine = ++gen;
      schedule(() => {
        if (mine === gen) flush();
      });
    },
    flush,
    get pending() {
      return pending;
    },
  };
}
