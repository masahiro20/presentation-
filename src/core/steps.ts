/**
 * 長い仕事を「区切り」のある形（ジェネレーター）で書いておき、いちどに行うことも、画面へ返しながら行うこともできるようにする。
 * 区切りでは「続けてよいか」を確かめる関数を返す（描画の側の終わりを待つとき）。いちどに行うときは確かめずに続ける。
 */
export type Wait = () => boolean;
export type Steps<T> = Generator<Wait, T, void>;
/** 待つ物の無い区切り */
export const REST: Wait = () => true;

/** いちどに最後まで行う */
export function runNow<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** 画面へ返しながら行う。alive が false になったら、そこでやめて null */
export async function runSliced<T>(steps: Steps<T>, alive: () => boolean, pause: () => Promise<void> = () => new Promise((r) => setTimeout(r, 8)), budget = 30, now = () => performance.now()): Promise<T | null> {
  let t0 = now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (now() - t0 <= budget && r.value()) continue;
    do {
      await pause();
      if (!alive()) return null;
    } while (!r.value());
    t0 = now();
  }
}
