/**
 * 想定の家を選ぶ・動かす・回す・大きさを変える・足す・複製する・消す・取り消す、の操作をひとまとめにしたもの。
 * 日照だけの画面の地図・3D と、本体の日照の 3 か所が同じこれを使う（家の値の置き場と、絵との行き来だけを渡す）。
 *
 * 決まり:
 *  - 動かせるのは選んだ家だけ（選ぶ前の家の上でドラッグしても視点が動くだけ。知らないうちに家がずれない）
 *  - 置いた家はそのまま選ばれ、つまみが出る（置くモードは 1 棟で終わる。並べるなら「複製」）
 *  - 動かしている間は絵だけを動かし、離したときに 1 回だけ書く（重くしない）
 *  - Esc は 1 つずつ戻る: 動かしている途中 → 置くモード → 選んでいる家
 */
import { toast } from '../dom';
import { PLANNED_DEFAULT_LABEL, type EN, type PlannedHouse } from '../../sun/plannedHouse';
import { duplicatePlanned, nextPlannedLabel, rotatedPatch } from '../../sun/plannedFields';
import { recordEdit, type EditHistory, type SnapshotStore } from '../../sun/editHistory';
import { alignedLabel, sizeText, type PlaceBox, type SnapTarget } from '../../sun/placeMath';
import { HouseCard } from './card';
import { PlaceOverlay, type PlaceView } from './overlay';
import { runHistory, typingIn, undoKey } from './bar';

/** 家の値の置き場（日照だけの画面は study、本体は SunContext） */
export interface HouseStore extends SnapshotStore {
  list: () => { id: string; house: PlannedHouse }[];
  /** 足して id を返す */
  add: (h: Partial<PlannedHouse>) => string;
  update: (id: string, patch: Partial<PlannedHouse>) => boolean;
  remove: (id: string) => boolean;
}

/** 置く形 */
export interface PlaceShape {
  label: string;
  width: number;
  depth: number;
  height: number;
  rotDeg: number;
  make: (p: EN) => Partial<PlannedHouse>;
}

export interface HousePlacerOptions {
  view: PlaceView;
  store: HouseStore;
  history: EditHistory;
  /** 吸い付く相手 */
  targets: (near: EN) => SnapTarget[];
  /** 動かしている間の絵（box = null で元に戻す） */
  preview: (id: string, before: PlaceBox, box: PlaceBox | null) => void;
  /** 家をつかんでいる間は視点・地図を止める */
  busy?: (on: boolean) => void;
  /** 家の説明（建物からの方向・距離） */
  where: (id: string) => string;
  /** 重なりなどの注意 */
  warn?: (h: PlannedHouse) => string | null;
  /** 選んだ・置くモード・動かしているが変わった（帯・一覧・強調を合わせる） */
  onState: () => void;
  bottomBar?: HTMLElement | null;
  right?: number;
}

export const houseBox = (h: PlannedHouse): PlaceBox => ({ ce: h.ce, cn: h.cn, rotDeg: h.rotDeg, width: h.width, depth: h.depth });
/** 選んでいるときの案内（帯の 1 文） */
export const SAY_SELECTED = '家をつかんで動かす・丸で回す・四角で大きさを変える';

export class HousePlacer {
  readonly overlay: PlaceOverlay;
  private card: HouseCard | null = null;
  private sel: string | null = null;
  private shape: PlaceShape | null = null;
  private quiet = 0;

  constructor(private readonly o: HousePlacerOptions) {
    this.overlay = new PlaceOverlay({
      view: o.view,
      onDragging: (k) => {
        this.card?.setDragging(!!k);
        o.busy?.(!!k);
        o.onState();
      },
      onLayout: (r) => this.card?.place(r),
    });
  }

  get selected(): string | null {
    return this.sel;
  }
  get armed(): PlaceShape | null {
    return this.shape;
  }
  /** 押した所の東・北 (m) */
  unproject(e: { clientX: number; clientY: number }): EN | null {
    return this.o.view.unproject(e.clientX, e.clientY);
  }
  house(id: string | null = this.sel): PlannedHouse | null {
    return id ? (this.o.store.list().find((x) => x.id === id)?.house ?? null) : null;
  }

  /** 値を変える操作を記録つきで行う（変わらなければ記録しない）。画面の側のまとめた操作（隣に並べるなど）にも使う */
  edit<T>(label: string, fn: () => T, merge?: string): T {
    this.quiet++;
    let r: T;
    try {
      r = recordEdit(this.o.history, this.o.store, label, fn, merge);
    } finally {
      this.quiet--;
    }
    this.refresh();
    return r;
  }

  select(id: string | null): void {
    if (id && !this.house(id)) id = null;
    if (id && this.shape) this.disarm();
    if (id === this.sel) {
      if (id) this.refresh();
      return;
    }
    this.sel = id;
    this.card?.dispose();
    this.card = null;
    if (!id) {
      this.overlay.show(null);
      this.o.onState();
      return;
    }
    const h = this.house(id)!;
    this.card = new HouseCard({
      host: this.o.view.host,
      get: () => this.house(id),
      where: () => {
        const cur = this.house(id);
        return (cur && this.o.warn?.(cur)) || this.o.where(id);
      },
      aligned: () => this.aligned(),
      patch: (p) => this.update(p, '想定の家を直す'),
      rotate: (d) => this.rotate(d),
      duplicate: () => this.duplicate(),
      remove: () => this.remove(),
      close: () => this.select(null),
      bottomBar: this.o.bottomBar,
      right: this.o.right,
    });
    this.overlay.show({
      box: houseBox(h),
      resizable: true,
      targets: () => this.targets(),
      onPreview: (b) => {
        const cur = this.house(id);
        if (cur) this.o.preview(id, houseBox(cur), b);
      },
      onCancel: () => {
        const cur = this.house(id);
        if (cur) this.o.preview(id, houseBox(cur), null);
      },
      onCommit: (b, before, kind) => {
        this.o.preview(id, before, null);
        const patch: Partial<PlannedHouse> = kind === 'move' ? { ce: b.ce, cn: b.cn } : kind === 'rotate' ? { rotDeg: b.rotDeg } : { ce: b.ce, cn: b.cn, width: b.width, depth: b.depth };
        this.edit(kind === 'move' ? '想定の家を動かす' : kind === 'rotate' ? '想定の家を回す' : '想定の家の大きさ', () => this.o.store.update(id, patch));
      },
    });
    this.o.onState();
  }

  private targets(): SnapTarget[] {
    const h = this.house();
    return h ? this.o.targets({ e: h.ce, n: h.cn }) : [];
  }
  private aligned(): string | null {
    const h = this.house();
    return h ? alignedLabel(h.rotDeg, this.targets()) : null;
  }

  private update(p: Partial<PlannedHouse>, label: string, merge?: string): boolean {
    const id = this.sel;
    return !!id && this.edit(label, () => this.o.store.update(id, p), merge);
  }
  rotate(deg: number): void {
    const h = this.house();
    if (h) this.update(rotatedPatch(h, deg), '想定の家を回す');
  }
  nudge(de: number, dn: number): void {
    const h = this.house();
    if (h) this.update({ ce: h.ce + de, cn: h.cn + dn }, '想定の家を動かす', `nudge:${this.sel}`);
  }
  duplicate(): void {
    const h = this.house();
    if (!h) return;
    const list = this.o.store.list();
    const label = nextPlannedLabel(list.map((x) => x.house.label));
    // 隣がもう埋まっていれば、その先の空いている所へ（同じ所に 2 棟重ねない）
    let c = duplicatePlanned(h, label);
    const step = { e: c.ce! - h.ce, n: c.cn! - h.cn };
    for (let i = 0; i < 20 && list.some((x) => Math.hypot(x.house.ce - c.ce!, x.house.cn - c.cn!) < 1); i++) c = { ...c, ce: c.ce! + step.e, cn: c.cn! + step.n };
    this.select(this.edit('想定の家を複製', () => this.o.store.add(c)));
  }
  remove(id: string | null = this.sel): void {
    const h = this.house(id);
    if (!h || !id) return;
    if (id === this.sel) this.select(null);
    if (this.edit('想定の家を削除', () => this.o.store.remove(id))) toast(`「${h.label ?? PLANNED_DEFAULT_LABEL}」を削除しました（取り消しで戻せます）`, 'ok');
  }

  // ---- 足す ----
  arm(s: PlaceShape | null): void {
    if (!s) {
      this.disarm();
      this.o.onState();
      return;
    }
    if (this.sel) this.select(null);
    this.shape = s;
    this.overlay.setGhost(null);
    this.o.onState();
  }
  private disarm(): void {
    this.shape = null;
    this.overlay.setGhost(null);
  }
  /** カーソルの下に、置く家の見本を出す（null で消す） */
  ghostAt(p: EN | null): void {
    const s = this.shape;
    this.overlay.setGhost(s && p ? { box: { ce: p.e, cn: p.n, rotDeg: s.rotDeg, width: s.width, depth: s.depth }, height: s.height, text: `${s.label}　${sizeText(s)}` } : null);
  }
  /** 押した所に置いて、そのまま選ぶ */
  placeAt(p: EN): string | null {
    const s = this.shape;
    if (!s) return null;
    const label = nextPlannedLabel(this.o.store.list().map((x) => x.house.label));
    const id = this.edit('想定の家を足す', () => this.o.store.add({ label, ...s.make(p) }));
    this.disarm();
    this.select(id);
    return id;
  }

  // ---- 取り消し・キー ----
  undo(): boolean {
    this.overlay.cancel();
    const r = runHistory(this.o.history, 'undo');
    this.refresh();
    return r;
  }
  redo(): boolean {
    this.overlay.cancel();
    const r = runHistory(this.o.history, 'redo');
    this.refresh();
    return r;
  }
  /** 1 つ戻る。何かやめたら true */
  escape(): boolean {
    if (this.overlay.cancel()) return true;
    if (this.shape) {
      this.arm(null);
      return true;
    }
    if (this.sel) {
      this.select(null);
      return true;
    }
    return false;
  }
  /** 家のキー（入力欄の中では効かせない）。扱ったら true（呼び出し側で既定の動きを止める） */
  key(e: KeyboardEvent, opts: { history?: boolean } = {}): boolean {
    if (typingIn(e.target)) return false;
    if (e.key === 'Escape') return this.escape();
    const u = undoKey(e);
    if (u) {
      if (opts.history === false) return false;
      return u === 'undo' ? this.undo() : this.redo();
    }
    if (!this.sel || e.altKey) return false;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      this.duplicate();
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    // つかんでいる間は、ほかのキーで値を変えない
    if (this.overlay.holding) return e.key !== 'Shift';
    const s = e.shiftKey ? 1 : 0.1;
    switch (e.key) {
      case 'r':
      case 'R':
        this.rotate(e.shiftKey ? -90 : 90);
        return true;
      case 'Delete':
      case 'Backspace':
        this.remove();
        return true;
      case 'ArrowUp':
        this.nudge(0, s);
        return true;
      case 'ArrowDown':
        this.nudge(0, -s);
        return true;
      case 'ArrowLeft':
        this.nudge(-s, 0);
        return true;
      case 'ArrowRight':
        this.nudge(s, 0);
        return true;
      default:
        return false;
    }
  }

  /** 家の値が変わった・消えた（ほかの操作・取り消し・作り直し）: つまみと欄を合わせる */
  refresh(): void {
    if (this.quiet) return;
    if (this.sel) {
      const h = this.house();
      if (!h) {
        this.select(null);
        return;
      }
      if (this.overlay.holding && JSON.stringify(houseBox(h)) !== this.heldBox) this.overlay.cancel();
      this.heldBox = JSON.stringify(houseBox(h));
      this.overlay.setBox(houseBox(h));
      this.card?.sync();
    }
    this.o.onState();
  }
  private heldBox = '';

  dispose(): void {
    this.disarm();
    this.sel = null;
    this.card?.dispose();
    this.card = null;
    this.overlay.dispose();
  }
}
