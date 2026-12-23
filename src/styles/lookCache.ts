/**
 * 素材の絵・マテリアルの置き場。最近使った見た目（テイスト）の分だけを残し、古い分は手放す。
 *
 * 1 つのテイストで 1024 角の絵を何十枚も作る。以前は作った物をずっと持ち続けていたので、テイストを順に見比べるだけで
 * メモリが増え続け、機械によっては画面ごと落ちていた。
 */
export class LookCache<T> {
  private map = new Map<string, { value: T; look: number }>();
  private look = 0;

  /** @param drop 手放すときの後始末（GPU の絵を消すなど） */
  constructor(private drop: (v: T) => void = () => {}) {}

  get size(): number {
    return this.map.size;
  }

  /** 取り出す（使った印を付ける） */
  get(key: string): T | undefined {
    const e = this.map.get(key);
    if (e) e.look = this.look;
    return e?.value;
  }

  set(key: string, value: T): void {
    this.map.set(key, { value, look: this.look });
  }

  /** 見た目を 1 つ作り終えた: 直近 keep 個の見た目で使っていない物を手放す */
  nextLook(keep: number): void {
    for (const [k, e] of this.map)
      if (e.look <= this.look - keep) {
        this.map.delete(k);
        this.drop(e.value);
      }
    this.look++;
  }

  clear(): void {
    for (const e of this.map.values()) this.drop(e.value);
    this.map.clear();
  }
}
