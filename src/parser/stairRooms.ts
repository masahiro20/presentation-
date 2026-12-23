/**
 * 階段の区画を分ける
 *
 * リビング階段・ホールから上がる階段は、昇り口に壁も戸も無いので、区画（壁で囲まれた範囲）としては LDK・ホール・パントリーと一続きになる。
 * そのまま 1 つの部屋にすると「ＬＤＫ・階段 26.6 帖（図面は 22.8 帖）」のように帖数が合わず、床の拾いにも階段の分が入る。
 * 階段の範囲（段の線から読んだ矩形）が分かったら、その中を「階段」という別の区画にする。
 *
 * 升目のラベル（区画の番号）だけを書き換える。壁は足さないので、区画どうしの境はぴったり合う（すき間も重なりも無い）。
 */
import type { Floor, Stair, Vec2 } from '../core/types';
import { bboxOf, type BBox } from '../core/geometry';
import { erodeMask, type Grid } from './raster';

export interface StairCarve {
  /** 階段の区画のラベル（新しい番号） */
  stairLabel: number;
  /** 元の区画から切り離された、名前のある（または広い）別の区画のラベル（新しい番号）。元のラベルは「主な残り」に残る */
  extraLabels: number[];
  /** 階段の区画に入れた、名前の無い小さな残り（昇り口の前の踏み込み・回り段）の升の数 */
  joinedCells: number;
}

export interface StairCarveOptions {
  /** 残りの区画の名前の位置（階段の範囲の外にあるもの）。これが入った残りは別の区画として残す */
  namedPoints: Vec2[];
  /** 残りのうち「主な区画」（元のラベルを引き継ぐ）を決める位置。無ければいちばん広い名前付きの残り */
  mainPoint?: Vec2 | null;
  /** 名前の無い残りを階段に含める広さの上限 (㎡)。既定 2.5 */
  joinMaxM2?: number;
  /** 残りがこれより狭ければ分けない (㎡)。既定 1.5 */
  minRestM2?: number;
  /** 範囲の中の、階段ではない所（かね折れ階段の外接四角の残りの 1/4 に、部屋の名前が書いてあるとき）。ここは切り出さない */
  keepOut?: BBox | null;
}

/**
 * かね折れ階段の外接四角のうち、段の無い残りの四角。外へ向いた 2 辺は out（300）だけ広げて返す（階段の範囲と壁の間の細い帯まで含める）。
 * legs = 段のある 2 列の四角（core/stairs.ts の stairFootprint）
 */
export function openQuarterOf(box: BBox, legs: BBox[], out = 300): BBox | null {
  if (legs.length !== 2) return null;
  const inLeg = (x: number, y: number) => legs.some((q) => x > q.minX && x < q.maxX && y > q.minY && y < q.maxY);
  const xs = [...new Set([box.minX, box.maxX, ...legs.flatMap((q) => [q.minX, q.maxX])])].sort((a, b) => a - b);
  const ys = [...new Set([box.minY, box.maxY, ...legs.flatMap((q) => [q.minY, q.maxY])])].sort((a, b) => a - b);
  let r: BBox | null = null;
  for (let i = 0; i + 1 < xs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++) {
      if (xs[i + 1] - xs[i] < 1 || ys[j + 1] - ys[j] < 1 || inLeg((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2)) continue;
      r = r ? { minX: Math.min(r.minX, xs[i]), minY: Math.min(r.minY, ys[j]), maxX: Math.max(r.maxX, xs[i + 1]), maxY: Math.max(r.maxY, ys[j + 1]) } : { minX: xs[i], minY: ys[j], maxX: xs[i + 1], maxY: ys[j + 1] };
    }
  if (!r) return null;
  if (r.minX <= box.minX + 1) r.minX -= out;
  else if (r.maxX >= box.maxX - 1) r.maxX += out;
  if (r.minY <= box.minY + 1) r.minY -= out;
  else if (r.maxY >= box.maxY - 1) r.maxY += out;
  return r;
}

/**
 * ラベル l の区画から、階段の範囲 box の中を新しい区画として切り出す。labels・sizes を書き換える。
 * 分けないとき（階段の範囲の半分以上がこの区画に無い・残りが狭い）は null
 */
export function carveStairRegion(grid: Grid, labels: Int32Array, sizes: number[], l: number, box: BBox, opts: StairCarveOptions): StairCarve | null {
  const { w, h, res } = grid;
  const cellM2 = (res * res) / 1e6;
  const [bx0, by0] = grid.cellOf({ x: box.minX + res / 2, y: box.minY + res / 2 });
  const [bx1, by1] = grid.cellOf({ x: box.maxX - res / 2, y: box.maxY - res / 2 });
  let x0 = Math.max(0, bx0);
  let y0 = Math.max(0, by0);
  let x1 = Math.min(w - 1, bx1);
  let y1 = Math.min(h - 1, by1);
  if (x1 < x0 || y1 < y0) return null;
  // 階段の範囲と壁の間に残る細い帯（240mm まで）は階段に含める。
  // 階段は手すり壁の細い線で囲まれて描かれ、本当の壁との間に 60〜100mm のすき間が残る。そのままだと、
  // 階段を囲む輪になった残り（ホール）の輪郭が階段ごと囲んでしまい、面積が二重になる（伊藤様邸 2 階）
  {
    const MAX = Math.round(240 / res);
    // 辺の外へ 1 列ずつ見る: 壁の列（8 割以上が壁）を覚えながら、この区画か壁だけの列の間は進む。ほかの区画・屋外が出たら止まる
    const reach = (line: (d: number) => number[] | null): number => {
      let last = 0;
      for (let d = 1; d <= MAX; d++) {
        const cells = line(d);
        if (!cells || !cells.length) break;
        let wall = 0;
        let own = 0;
        for (const i of cells) {
          if (grid.data[i] !== 0) wall++;
          else if (labels[i] === l) own++;
        }
        if (wall + own < cells.length * 0.95) break;
        if (wall >= cells.length * 0.8) last = d;
      }
      // いちばん外の壁の列の手前まで
      return Math.max(0, last - 1);
    };
    const row = (y: number, xa: number, xb: number) => {
      if (y < 0 || y >= h) return null;
      const out: number[] = [];
      for (let x = xa; x <= xb; x++) out.push(y * w + x);
      return out;
    };
    const col = (x: number, ya: number, yb: number) => {
      if (x < 0 || x >= w) return null;
      const out: number[] = [];
      for (let y = ya; y <= yb; y++) out.push(y * w + x);
      return out;
    };
    const top = reach((d) => row(y0 - d, x0, x1));
    const bottom = reach((d) => row(y1 + d, x0, x1));
    const left = reach((d) => col(x0 - d, y0, y1));
    const right = reach((d) => col(x1 + d, y0, y1));
    y0 -= top;
    y1 += bottom;
    x0 -= left;
    x1 += right;
  }
  const inBox: number[] = [];
  const ko = opts.keepOut ?? null;
  let boxCells = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      if (ko) {
        const c = grid.centerOf(x, y);
        if (c.x > ko.minX && c.x < ko.maxX && c.y > ko.minY && c.y < ko.maxY) continue;
      }
      boxCells++;
      if (labels[y * w + x] === l) inBox.push(y * w + x);
    }
  // 階段の範囲の半分以上がこの区画にあること（別の区画・壁にまたがる範囲は読み違いの疑い）
  if (inBox.length < boxCells * 0.5) return null;
  const rest = (sizes[l] ?? 0) - inBox.length;
  if (rest * cellM2 < (opts.minRestM2 ?? 1.5)) return null;

  const stairLabel = sizes.length;
  for (const i of inBox) labels[i] = stairLabel;
  sizes.push(inBox.length);
  sizes[l] = rest;

  // 残りのつながり（階段を抜いたので、階段の向こう側が離れ小島になることがある）
  const comp = new Int32Array(w * h);
  const comps: { cells: number[]; named: boolean; main: boolean }[] = [];
  const queue: number[] = [];
  for (let s = 0; s < labels.length; s++) {
    if (labels[s] !== l || comp[s]) continue;
    const id = comps.length + 1;
    const cells: number[] = [];
    comp[s] = id;
    queue.length = 0;
    queue.push(s);
    while (queue.length) {
      const i = queue.pop()!;
      cells.push(i);
      const x = i % w;
      const y = (i / w) | 0;
      if (x > 0 && labels[i - 1] === l && !comp[i - 1]) (comp[i - 1] = id), queue.push(i - 1);
      if (x < w - 1 && labels[i + 1] === l && !comp[i + 1]) (comp[i + 1] = id), queue.push(i + 1);
      if (y > 0 && labels[i - w] === l && !comp[i - w]) (comp[i - w] = id), queue.push(i - w);
      if (y < h - 1 && labels[i + w] === l && !comp[i + w]) (comp[i + w] = id), queue.push(i + w);
    }
    comps.push({ cells, named: false, main: false });
  }
  if (comps.length <= 1) return { stairLabel, extraLabels: [], joinedCells: 0 };

  // 位置 → 残りの番号（文字が壁の上にあるときは、8 升以内でいちばん近い升）
  const compAt = (p: Vec2): number => {
    const [cx, cy] = grid.cellOf(p);
    for (let r = 0; r <= 8; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const c = comp[y * w + x];
          if (c) return c;
        }
    return 0;
  };
  for (const p of opts.namedPoints) {
    const c = compAt(p);
    if (c) comps[c - 1].named = true;
  }
  const mainId = opts.mainPoint ? compAt(opts.mainPoint) : 0;
  let main = mainId ? comps[mainId - 1] : null;
  if (!main) main = comps.filter((c) => c.named).sort((a, b) => b.cells.length - a.cells.length)[0] ?? comps.slice().sort((a, b) => b.cells.length - a.cells.length)[0];
  main.main = true;

  const extraLabels: number[] = [];
  let joinedCells = 0;
  const joinMax = (opts.joinMaxM2 ?? 2.5) / cellM2;
  for (const c of comps) {
    if (c.main) continue;
    if (!c.named && c.cells.length < joinMax) {
      // 名前の無い小さな残り: 階段の一部（踏み込み・回り段・階段の上のホール）
      for (const i of c.cells) labels[i] = stairLabel;
      sizes[stairLabel] += c.cells.length;
      joinedCells += c.cells.length;
    } else {
      const nl = sizes.length;
      for (const i of c.cells) labels[i] = nl;
      sizes.push(c.cells.length);
      extraLabels.push(nl);
    }
    sizes[l] -= c.cells.length;
  }
  return { stairLabel, extraLabels, joinedCells };
}

/**
 * すでに別の区画として読めている階段（ラベル l）のまわりの細い帯を、階段に含める。
 *
 * 階段は手すり壁の細い線で囲まれて描かれ、本当の壁との間に 60〜100mm のすき間が残る。昇り口に壁が無いと、そのすき間が
 * 前のホールとつながり、ホールの輪郭（外周 1 本）が階段を輪のように囲んで面積が二重になる（有元様邸 2 階: ホール 4.1 帖が 6.1 帖に）。
 * 階段の範囲 box の中にある、ほかの区画の升のうち「幅 240mm 以下で、両側が壁か階段」の升を階段のラベルに書き換える。
 * canTake で相手の区画を選べる（収納・水まわりのような小さな部屋からは取らない）。書き換えた相手の区画のラベルを返す（無ければ空）
 */
export function absorbStairRing(grid: Grid, labels: Int32Array, sizes: number[], l: number, box: BBox, canTake: (label: number) => boolean = () => true): number[] {
  const { w, h, res } = grid;
  const [bx0, by0] = grid.cellOf({ x: box.minX + res / 2, y: box.minY + res / 2 });
  const [bx1, by1] = grid.cellOf({ x: box.maxX - res / 2, y: box.maxY - res / 2 });
  const x0 = Math.max(0, bx0);
  const y0 = Math.max(0, by0);
  const x1 = Math.min(w - 1, bx1);
  const y1 = Math.min(h - 1, by1);
  if (x1 < x0 || y1 < y0) return [];
  const MAX = Math.round(240 / res);
  const ok = new Map<number, boolean>();
  const takable = (fl: number) => {
    let v = ok.get(fl);
    if (v == null) ok.set(fl, (v = canTake(fl)));
    return v;
  };
  const foreign = (i: number) => grid.data[i] === 0 && labels[i] !== 0 && labels[i] !== l && takable(labels[i]);
  /** 升 i から (dx, dy) の向きへ、ほかの区画の升が続く数と、その先にあるもの（'edge' = 壁か階段、'far' = 240mm を超えて続く・屋外・升目の外） */
  const run = (x: number, y: number, dx: number, dy: number): { n: number; end: 'edge' | 'far' } => {
    for (let d = 1; d <= MAX + 1; d++) {
      const xx = x + dx * d;
      const yy = y + dy * d;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) return { n: d - 1, end: 'far' };
      const j = yy * w + xx;
      if (foreign(j)) continue;
      // 壁、または階段の升で止まる。屋外・ラベルの無い空きは帯の端ではない
      return { n: d - 1, end: grid.data[j] === 1 || labels[j] === l ? 'edge' : 'far' };
    }
    return { n: MAX + 1, end: 'far' };
  };
  const take: number[] = [];
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      if (!foreign(i)) continue;
      const a = run(x, y, -1, 0);
      const b = run(x, y, 1, 0);
      const c = run(x, y, 0, -1);
      const d = run(x, y, 0, 1);
      const thinX = a.end === 'edge' && b.end === 'edge' && a.n + b.n + 1 <= MAX;
      const thinY = c.end === 'edge' && d.end === 'edge' && c.n + d.n + 1 <= MAX;
      if (thinX || thinY) take.push(i);
    }
  if (!take.length) return [];
  const touched = new Set<number>();
  for (const i of take) {
    const fl = labels[i];
    touched.add(fl);
    sizes[fl] = Math.max(0, (sizes[fl] ?? 0) - 1);
    labels[i] = l;
  }
  sizes[l] = (sizes[l] ?? 0) + take.length;
  return [...touched];
}

/** 階段の範囲の中にある、階段以外の区画の部分 */
export interface StairPart {
  /** 相手の区画のラベル */
  label: number;
  cells: number[];
  /** 部分の範囲 (mm) */
  bbox: BBox;
  /** 口の辺（昇り口・降り口のある辺）に接している長さ (mm) */
  mouthLen: number;
}

/**
 * 階段の範囲 box の中にある、階段以外の区画（own に無いラベル）の升を、区画ごとに集める（広い順）。
 *
 * 折り返し階段の昇り始めの段は、玄関・ホールに開いていて壁が無い。段の間の中壁（手すり壁）で区画が切れると、
 * 昇り始めの側は玄関・ホールの区画の一部になり、「階段」は奥の半分だけになる（大崎様邸 1 階: 玄関 3.1 帖の半分が段だった）。
 * 階段に含めるかどうか（相手が玄関・ホールか、口の辺に接しているか、段の線・UP の文字があるか）は呼ぶ側が決める
 */
export function stairPartsInOtherRegions(grid: Grid, labels: Int32Array, own: Set<number>, box: BBox, entry: 'n' | 's' | 'e' | 'w'): StairPart[] {
  const { w, h, res } = grid;
  const [bx0, by0] = grid.cellOf({ x: box.minX + res / 2, y: box.minY + res / 2 });
  const [bx1, by1] = grid.cellOf({ x: box.maxX - res / 2, y: box.maxY - res / 2 });
  const x0 = Math.max(0, bx0);
  const y0 = Math.max(0, by0);
  const x1 = Math.min(w - 1, bx1);
  const y1 = Math.min(h - 1, by1);
  if (x1 < x0 || y1 < y0) return [];
  // 口の辺から 200mm までの帯に入っている升の位置（辺に沿った向き）を数える
  const band = Math.max(2, Math.round(200 / res));
  const acc = new Map<number, { cells: number[]; minX: number; minY: number; maxX: number; maxY: number; mouth: Set<number> }>();
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      if (grid.data[i] !== 0) continue;
      const fl = labels[i];
      if (!fl || own.has(fl)) continue;
      let a = acc.get(fl);
      if (!a) acc.set(fl, (a = { cells: [], minX: x, minY: y, maxX: x, maxY: y, mouth: new Set() }));
      a.cells.push(i);
      if (x < a.minX) a.minX = x;
      if (x > a.maxX) a.maxX = x;
      if (y < a.minY) a.minY = y;
      if (y > a.maxY) a.maxY = y;
      const nearMouth = entry === 'n' ? y - y0 < band : entry === 's' ? y1 - y < band : entry === 'w' ? x - x0 < band : x1 - x < band;
      if (nearMouth) a.mouth.add(entry === 'n' || entry === 's' ? x : y);
    }
  return [...acc.entries()]
    .map(([label, a]) => ({
      label,
      cells: a.cells,
      bbox: { minX: grid.ox + a.minX * res, minY: grid.oy + a.minY * res, maxX: grid.ox + (a.maxX + 1) * res, maxY: grid.oy + (a.maxY + 1) * res },
      mouthLen: a.mouth.size * res,
    }))
    .sort((p, q) => q.cells.length - p.cells.length);
}

/**
 * 区画 l を、戸口ほどの狭い口（くびれ）で分ける: front の側の升を新しいラベルにして返す。分けないときは null。
 *
 * 階段の昇り口の前の床は通路。その床が収納の名前の区画に入っているのは、収納と通路の間の壁・戸（R の角の壁など）が読めず、
 * 狭い口でひと続きになったもの（提案図（2 世帯の家）の 1 階: 階段の前の廊下が「土間収納」とひと続きで、「昇り口が土間収納に向いています」と出ていた）。
 * 区画を口の幅の半分だけ痩せさせると、くびれで 2 つ以上のかたまりに切れる。front のあるかたまりと、keep（区画の名前の位置）のある
 * かたまりが別なら、升を近いほうのかたまりへ振り分けて分ける。壁は足さない（ラベルだけを書き換える）。
 *  - neck: これより狭い口をくびれとみなす（mm。既定 700 = 戸 1 枚の幅より狭い）
 *  - minM2: 分けた両方がこれより広いこと（㎡。既定 1.0）
 */
export function splitRegionAtNeck(grid: Grid, labels: Int32Array, sizes: number[], l: number, front: Vec2, keep: Vec2[], opts: { neck?: number; minM2?: number } = {}): number | null {
  const { w, h, res } = grid;
  const k = Math.max(1, Math.floor((opts.neck ?? 700) / 2 / res));
  const minCells = ((opts.minM2 ?? 1.0) * 1e6) / (res * res);
  const mask = new Uint8Array(w * h);
  let total = 0;
  for (let i = 0; i < mask.length; i++)
    if (labels[i] === l) {
      mask[i] = 1;
      total++;
    }
  if (total < minCells * 2) return null;
  const er = erodeMask(mask, w, h, k);
  // 痩せさせた区画のかたまり（4 近傍）
  const comp = new Int32Array(w * h);
  let n = 0;
  const stack: number[] = [];
  for (let i = 0; i < er.length; i++) {
    if (!er[i] || !mask[i] || comp[i]) continue;
    comp[i] = ++n;
    stack.push(i);
    while (stack.length) {
      const c = stack.pop()!;
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (d < 0 || d >= er.length || !er[d] || !mask[d] || comp[d]) continue;
        comp[d] = n;
        stack.push(d);
      }
    }
  }
  if (n < 2) return null;
  // 升を、近いほうのかたまりへ（区画の中だけを伝って）
  const owner = Int32Array.from(comp);
  let frontier: number[] = [];
  for (let i = 0; i < owner.length; i++) if (owner[i]) frontier.push(i);
  while (frontier.length) {
    const nextF: number[] = [];
    for (const c of frontier) {
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (d < 0 || d >= mask.length || !mask[d] || owner[d]) continue;
        owner[d] = owner[c];
        nextF.push(d);
      }
    }
    frontier = nextF;
  }
  const ownerAt = (p: Vec2): number => {
    const [x, y] = grid.cellOf(p);
    return x < 0 || y < 0 || x >= w || y >= h ? 0 : owner[y * w + x];
  };
  const cf = ownerAt(front);
  if (!cf) return null;
  const kept = keep.map(ownerAt).filter((c) => c > 0);
  // 名前の位置が区画の中に無い（どちらの側か分からない）・front と同じ側 → 分けない
  if (!kept.length || kept.includes(cf)) return null;
  let take = 0;
  for (let i = 0; i < owner.length; i++) if (owner[i] === cf) take++;
  if (take < minCells || total - take < minCells) return null;
  const nl = sizes.length;
  sizes.push(take);
  sizes[l] = (sizes[l] ?? total) - take;
  for (let i = 0; i < owner.length; i++) if (owner[i] === cf) labels[i] = nl;
  return nl;
}

/**
 * 「階段」と書かれた区画（2 ㎡以上）で、その階にも上下の階にも、段の形が 1 つも置けていないもの（斜めの壁に沿う階段など）。
 * 形は決めつけず、要確認に出す。切り替え: globalThis.__NO_STAIRLESS_NOTE
 */
export function stairlessRooms(floors: Pick<Floor, 'level' | 'rooms' | 'stairs'>[]): { level: number; name: string }[] {
  if ((globalThis as { __NO_STAIRLESS_NOTE?: boolean }).__NO_STAIRLESS_NOTE) return [];
  const out: { level: number; name: string }[] = [];
  for (const f of floors)
    for (const r of f.rooms) {
      if (r.type !== 'stairs' || r.inferred || r.area < 2) continue;
      const b = bboxOf(r.polygon);
      const meets = (st: Stair) => Math.min(b.maxX, st.maxX) - Math.max(b.minX, st.minX) > 300 && Math.min(b.maxY, st.maxY) - Math.max(b.minY, st.minY) > 300;
      if (!floors.some((g) => Math.abs(g.level - f.level) <= 1 && g.stairs.some(meets))) out.push({ level: f.level, name: r.name });
    }
  return out;
}
