/**
 * 3D 間取り図の室名の文字（お客様が、部屋の並びと広さをひと目で読むための文字）。
 *  - 白い札ではなく、図面の文字のように「文字だけ」を置く（白い縁取りつき）。札が部屋・家具・階段を隠さない
 *  - 文字は部屋の幅・奥行きに収まる大きさへ縮める（読める下限まで）。収まらなければ、室名を 2 行に折る → 帖数を外す の順に小さい形へ
 *  - それでも重なる文字は、広い部屋を優先して残す
 * 置き方（layoutPlanLabels）は画面の画素だけで決まる純粋な計算。文字の絵（planLabelCanvas）だけがブラウザの canvas を使う
 */

/** 文字の形 1 つ（等倍のときの画面上の大きさ px） */
export interface PlanLabelVariant {
  key: string;
  w: number;
  h: number;
}
export interface PlanLabelItem {
  id: string;
  /** 文字の中心（画面 px） */
  x: number;
  y: number;
  /** その位置での部屋の幅・奥行き（画面 px） */
  roomW: number;
  roomH: number;
  /** 大きいほど優先して残す（部屋の広さ） */
  priority: number;
  /** 文字の形。見せたい順（室名＋帖数 → 室名を 2 行に折る＋帖数 → 室名だけ → 室名を 2 行に折る） */
  variants: PlanLabelVariant[];
}
export interface PlanLabelPlaced {
  id: string;
  key: string;
  scale: number;
  show: boolean;
}

/** 読める下限（等倍に対する倍率）。これより小さくはしない */
export const PLAN_LABEL_MIN_SCALE = 0.7;
/** 部屋の幅・奥行きのうち、文字に使ってよい割合 */
const ROOM_USE = 0.92;

/**
 * 3D 間取り図の文字の置き方を決める。
 * 部屋に収まる形を見せたい順に探し（下限まで縮めてよい）、どれも収まらない小さな部屋は、いちばんはみ出しの少ない形を下限の大きさで置く。
 * 広い部屋から順に置き、先に置いた文字に重なるときは、ほかの形を試し、どれも重なるなら出さない
 */
export function layoutPlanLabels(items: PlanLabelItem[], minScale = PLAN_LABEL_MIN_SCALE): PlanLabelPlaced[] {
  const out = new Map<string, PlanLabelPlaced>();
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const order = [...items].sort((a, b) => b.priority - a.priority);
  for (const it of order) {
    const fit = (v: PlanLabelVariant) => Math.min(1, (it.roomW * ROOM_USE) / Math.max(1, v.w), (it.roomH * ROOM_USE) / Math.max(1, v.h));
    // 収まる形（見せたい順）→ 収まらない形（はみ出しの少ない順）
    const fits = it.variants.filter((v) => fit(v) >= minScale).map((v) => ({ v, k: fit(v) }));
    const over = it.variants
      .filter((v) => fit(v) < minScale)
      .sort((a, b) => fit(b) - fit(a))
      .map((v) => ({ v, k: minScale }));
    let done: PlanLabelPlaced | null = null;
    for (const c of [...fits, ...over]) {
      const w = c.v.w * c.k;
      const h = c.v.h * c.k;
      const r = { x0: it.x - w / 2, x1: it.x + w / 2, y0: it.y - h / 2, y1: it.y + h / 2 };
      if (placed.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0)) continue;
      placed.push(r);
      done = { id: it.id, key: c.v.key, scale: c.k, show: true };
      break;
    }
    out.set(it.id, done ?? { id: it.id, key: it.variants[0]?.key ?? '', scale: minScale, show: false });
  }
  return items.map((it) => out.get(it.id)!);
}

/** 室名を 2 行に折る（6 文字以上。真ん中で折る。長音・小書きの文字で行を始めない） */
export function wrapRoomName(name: string): [string, string] | null {
  const ch = [...name];
  if (ch.length < 6) return null;
  let k = Math.ceil(ch.length / 2);
  while (k < ch.length - 1 && /[ーァィゥェォッャュョ・、。）)]/.test(ch[k])) k++;
  return [ch.slice(0, k).join(''), ch.slice(k).join('')];
}

/** 文字の形の作り方（どの行を、どの字の大きさで） */
export interface PlanLabelSpec {
  key: string;
  lines: { text: string; sub?: boolean }[];
}

/** 室名と帖数から、文字の形を見せたい順に並べる */
export function planLabelSpecs(name: string, sub: string): PlanLabelSpec[] {
  const two = wrapRoomName(name);
  const subLine = sub ? [{ text: sub, sub: true }] : [];
  const list: PlanLabelSpec[] = [];
  if (sub) list.push({ key: 'n1s', lines: [{ text: name }, ...subLine] });
  if (sub && two) list.push({ key: 'n2s', lines: [{ text: two[0] }, { text: two[1] }, ...subLine] });
  list.push({ key: 'n1', lines: [{ text: name }] });
  if (two) list.push({ key: 'n2', lines: [{ text: two[0] }, { text: two[1] }] });
  return list;
}

/** 文字の絵の作り（canvas の px。2 倍で描く） */
const S = 2;
const NAME_PX = 22 * S;
const SUB_PX = 16 * S;
const HALO = 5 * S;
const FONT = '"Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif';
const nameFont = `600 ${NAME_PX}px ${FONT}`;
const subFont = `500 ${SUB_PX}px ${FONT}`;
const lineH = (sub?: boolean) => Math.round((sub ? SUB_PX : NAME_PX) * 1.22);
/** canvas の 1px が、画面の高さに占める割合（室名の字の高さ = 画面の高さの 2.9%。1080p の資料で 31px、縮めた下限で 22px） */
export const PLAN_LABEL_UNIT = 0.029 / NAME_PX;

/** 文字の形の大きさ（canvas px）を測る。ブラウザの外では null */
let measureCtx: CanvasRenderingContext2D | null = null;
export function measurePlanLabel(spec: PlanLabelSpec): { w: number; h: number } | null {
  if (typeof document === 'undefined') return null;
  const g = (measureCtx ??= document.createElement('canvas').getContext('2d'));
  if (!g) return null;
  let w = 0;
  let h = 0;
  for (const l of spec.lines) {
    g.font = l.sub ? subFont : nameFont;
    w = Math.max(w, g.measureText(l.text).width);
    h += lineH(l.sub);
  }
  return { w: Math.ceil(w + HALO * 2), h: Math.ceil(h + HALO * 2) };
}

/** 文字の絵（白い縁取りの濃い文字。背景は透明）。ブラウザの外では null */
export function planLabelCanvas(spec: PlanLabelSpec): HTMLCanvasElement | null {
  const size = measurePlanLabel(spec);
  if (!size) return null;
  const c = document.createElement('canvas');
  c.width = size.w;
  c.height = size.h;
  const g = c.getContext('2d');
  if (!g) return null;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  let y = HALO;
  for (const l of spec.lines) {
    const lh = lineH(l.sub);
    g.font = l.sub ? subFont : nameFont;
    g.lineWidth = HALO;
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.strokeText(l.text, c.width / 2, y + lh / 2);
    g.fillStyle = l.sub ? '#474b54' : '#1d2026';
    g.fillText(l.text, c.width / 2, y + lh / 2);
    y += lh;
  }
  return c;
}

/**
 * 部屋の多角形（x・z）を、点 (px, pz) を通る横線・縦線で切ったときの、その点を含む区間（[x0, x1] と [z0, z1]）。
 * L 字の部屋でも、文字を置く所の幅・奥行きが分かる。点が多角形の外なら、外接の箱
 */
export function roomSpanAt(poly: { x: number; y: number }[], px: number, pz: number): { x0: number; x1: number; z0: number; z1: number } {
  const cut = (along: 'x' | 'y', at: number, v: number): [number, number] | null => {
    const other = along === 'x' ? 'y' : 'x';
    const hits: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (a[other] > at === b[other] > at) continue;
      hits.push(a[along] + ((at - a[other]) / (b[other] - a[other])) * (b[along] - a[along]));
    }
    hits.sort((p, q) => p - q);
    for (let i = 0; i + 1 < hits.length; i += 2) if (v >= hits[i] - 1e-6 && v <= hits[i + 1] + 1e-6) return [hits[i], hits[i + 1]];
    return null;
  };
  const xs = cut('x', pz, px);
  const zs = cut('y', px, pz);
  const bx = [Math.min(...poly.map((p) => p.x)), Math.max(...poly.map((p) => p.x))];
  const bz = [Math.min(...poly.map((p) => p.y)), Math.max(...poly.map((p) => p.y))];
  return { x0: (xs ?? bx)[0], x1: (xs ?? bx)[1], z0: (zs ?? bz)[0], z1: (zs ?? bz)[1] };
}

/**
 * 3D 間取り図を「図面のように澄んだ絵」にするか（方位の印の円盤を出さない・光のにじみと周辺減光を掛けない）。
 * 白い台の上の絵に写真の仕上げ（明るい所のにじみ）を掛けると、全体が白くかすみ、文字が二重にぶれて見えていた。
 * __NO_PLAN3D_CLEAN を立てると以前のまま
 */
export function planLookClean(): boolean {
  return !(globalThis as { __NO_PLAN3D_CLEAN?: boolean }).__NO_PLAN3D_CLEAN;
}
/** 3D 間取り図の室名を、白い札ではなく文字だけで置くか。__NO_PLAN3D_TEXT_LABELS を立てると以前の札 */
export function planTextLabels(): boolean {
  return !(globalThis as { __NO_PLAN3D_TEXT_LABELS?: boolean }).__NO_PLAN3D_TEXT_LABELS;
}

/**
 * 輪切り模型の方位の印を置く角を選ぶ。印は建物の箱の 4 つの角の外に置ける。
 * いまの角が画面にすっぽり入っていればそのまま（カメラを回すたびに印が飛び回らない）。入っていなければ、すっぽり入る角のうち
 * 画面のいちばん下（手前。壁の陰にならない）の角へ移す。どの角も入らなければ出さない（-1）。画面の縁で半分に切れた印は出さない
 * @param ndc 4 つの角の、画面上の位置（-1〜1。z > 1 はカメラの後ろ）
 * __NO_NORTH_MARK_IN_FRAME を立てると、いつも最初の角（以前の置き方）
 */
export function pickNorthCorner(ndc: { x: number; y: number; z: number }[], current: number, marginX = 0.1, marginY = 0.16): number {
  if ((globalThis as { __NO_NORTH_MARK_IN_FRAME?: boolean }).__NO_NORTH_MARK_IN_FRAME) return 0;
  const inside = (q: { x: number; y: number; z: number } | undefined) => !!q && q.z < 1 && Math.abs(q.x) < 1 - marginX && Math.abs(q.y) < 1 - marginY;
  if (inside(ndc[current])) return current;
  let best = -1;
  for (let i = 0; i < ndc.length; i++) if (inside(ndc[i]) && (best < 0 || ndc[i].y < ndc[best].y)) best = i;
  return best;
}

/**
 * 視点から点までの見通しを、箱（建物の輪切りの下の塊）がさえぎるか。
 * 建物の向こう側の角に置いた方位の印は、地面の輪が建物に隠れて「N」の字だけが部屋の上に浮いて見えた。そういう角には置かない
 */
export function sightBlockedByBox(eye: { x: number; y: number; z: number }, pt: { x: number; y: number; z: number }, box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const k of ['x', 'y', 'z'] as const) {
    const d = pt[k] - eye[k];
    if (Math.abs(d) < 1e-9) {
      if (eye[k] < box.min[k] || eye[k] > box.max[k]) return false;
      continue;
    }
    const a = (box.min[k] - eye[k]) / d;
    const b = (box.max[k] - eye[k]) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
    if (t0 > t1) return false;
  }
  return true;
}
