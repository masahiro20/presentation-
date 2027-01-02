/**
 * 回り段の線から階段を読む（スイッチ winderStairs）。
 * 曲がり角の升は、内側の角の 1 点から 30°・60° に開く 2 本の線で 3 段に割って描く。この形は階段のほかにほとんど無いので、段の数に関係なく手がかりになる。
 *  - 列だけ読めていて角の升が落ちている階段 → 升まで広げて、かね折れにする（手前に壁の無い升・番号から読んだ列・壁まで遠い升）
 *  - 切断線のある下の階の図（角の升と 2〜3 段しか見えない）→ UP の文字があれば、見えている段から階段にする
 */
import type { Stair, Vec2 } from '../core/types';
import { cornerMouth } from './stairCorners';
import type { Seg } from './walls';

type Side = Stair['entry'];
type Rect = { minX: number; minY: number; maxX: number; maxY: number };

export interface Winder {
  /** 曲がる内側の角 */
  p: Vec2;
  /** 角の升のある向き（±1） */
  sx: number;
  sy: number;
  /** 角の升（内側の角から、斜めの線の先まで） */
  cell: Rect;
  steps: 2 | 3;
  /** 升から出る 2 つの列の長さ（段の線が等間隔に続く所まで）と段の数。y = 縦に延びる列、x = 横に延びる列 */
  lanes: { y: { len: number; n: number }; x: { len: number; n: number } };
}

const NEAR = 150;
const PITCH = [180, 330] as const;

/** 内側の角から、列の向きに等間隔で並ぶ段の線をたどる */
function follow(segs: Seg[], p: Vec2, dir: number, vertical: boolean, c0: number, c1: number): { len: number; n: number } {
  const A = (v: Vec2) => (vertical ? v.y : v.x);
  const C = (v: Vec2) => (vertical ? v.x : v.y);
  const w = c1 - c0;
  const ds = segs
    .filter((s) => Math.abs(A(s.a) - A(s.b)) < 8)
    .map((s) => ({ d: (A(s.a) - A(p)) * dir, lo: Math.min(C(s.a), C(s.b)), hi: Math.max(C(s.a), C(s.b)) }))
    .filter((q) => q.d > 50 && q.hi - q.lo <= w * 1.6 && Math.min(q.hi, c1) - Math.max(q.lo, c0) >= w * 0.7)
    .map((q) => q.d)
    .sort((a, b) => a - b);
  let [len, n, pitch] = [0, 0, 0];
  for (const d of ds) {
    const g = d - len;
    if (g > PITCH[1]) break;
    // 最初の 1 段は、内側の角の柱のぶん短いことがある
    if (n ? g < PITCH[0] || (pitch && Math.abs(g - pitch) > 30) : g < 60) continue;
    if (n) pitch ||= g;
    len = d;
    n++;
  }
  return { len, n };
}

export function findWinders(all: Seg[], wallAt: (p: Vec2) => boolean = () => false): Winder[] {
  const segs = all.filter((s) => !s.dashed && s.source === 'stroke');
  const rays: { p: Vec2; q: Vec2; deg: number }[] = [];
  for (const s of segs) {
    const [dx, dy] = [Math.abs(s.a.x - s.b.x), Math.abs(s.a.y - s.b.y)];
    const L = Math.hypot(dx, dy);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (L < 650 || L > 1800 || deg < 12 || deg > 78) continue;
    rays.push({ p: s.a, q: s.b, deg }, { p: s.b, q: s.a, deg });
  }
  const out: Winder[] = [];
  for (const r of rays) {
    const [sx, sy] = [Math.sign(r.q.x - r.p.x), Math.sign(r.q.y - r.p.y)];
    const fan = rays.filter((k) => Math.hypot(k.p.x - r.p.x, k.p.y - r.p.y) <= NEAR);
    const same = fan.filter((k) => Math.sign(k.q.x - k.p.x) === sx && Math.sign(k.q.y - k.p.y) === sy);
    // 四方に開く線（方位の印・植栽・吹抜の×）は階段ではない
    if (same.length !== fan.length) continue;
    const degs = same.map((k) => k.deg).sort((a, b) => a - b).filter((d, i, l) => !i || d - l[i - 1] > 8);
    if (degs.length < 2 || degs.length > 3 || degs[0] > 40 || degs[degs.length - 1] < 48) continue;
    let wx = Math.max(...same.map((k) => Math.abs(k.q.x - r.p.x)));
    let wy = Math.max(...same.map((k) => Math.abs(k.q.y - r.p.y)));
    if (Math.min(wx, wy) < 600 || Math.max(wx, wy) > 1650) continue;
    // 斜めの線が壁の塗りの下まで引かれている図: 升は壁の面まで
    const toWall = (alongX: boolean, far: number, w: number): number => {
      const hits = [0.25, 0.5, 0.75].map((k) => {
        for (let d = 550; d < far; d += 20) if (wallAt(alongX ? { x: r.p.x + sx * d, y: r.p.y + sy * w * k } : { x: r.p.x + sx * w * k, y: r.p.y + sy * d })) return d;
        return far;
      });
      return hits.sort((a, b) => a - b)[1];
    };
    [wx, wy] = [toWall(true, wx, wy), toWall(false, wy, wx)];
    if (Math.max(wx, wy) > 1480 || Math.min(wx, wy) < Math.max(wx, wy) * 0.55) continue;
    if (out.some((o) => o.sx === sx && o.sy === sy && Math.hypot(o.p.x - r.p.x, o.p.y - r.p.y) <= NEAR)) continue;
    const [x1, y1] = [r.p.x + sx * wx, r.p.y + sy * wy];
    const cell = { minX: Math.min(r.p.x, x1), maxX: Math.max(r.p.x, x1), minY: Math.min(r.p.y, y1), maxY: Math.max(r.p.y, y1) };
    const lanes = { y: follow(segs, r.p, -sy, true, cell.minX, cell.maxX), x: follow(segs, r.p, -sx, false, cell.minY, cell.maxY) };
    if (lanes.x.n + lanes.y.n < 2) continue;
    out.push({ p: r.p, sx, sy, cell, steps: 3, lanes });
  }
  return out;
}

const union = (a: Rect, b: Rect): Rect => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

/** 読めている階段に角の升を足す。足した階段を返す */
export function growByWinders(stairs: Stair[], winders: Winder[]): Stair[] {
  const grown: Stair[] = [];
  for (const w of winders) {
    const c = { x: (w.cell.minX + w.cell.maxX) / 2, y: (w.cell.minY + w.cell.maxY) / 2 };
    if (stairs.some((s) => c.x > s.minX && c.x < s.maxX && c.y > s.minY && c.y < s.maxY)) continue;
    for (const s of stairs) {
      if (s.tilt) continue;
      // 升に続く列か: 列の端が内側の角の位置にあり、幅が升と重なる
      const vertical = overlap(s.minX, s.maxX, w.cell.minX, w.cell.maxX) >= (w.cell.maxX - w.cell.minX) * 0.7;
      const level = overlap(s.minY, s.maxY, w.cell.minY, w.cell.maxY) >= (w.cell.maxY - w.cell.minY) * 0.7;
      if (vertical === level) continue;
      const edge = vertical ? (w.sy < 0 ? s.minY - w.p.y : w.p.y - s.maxY) : w.sx < 0 ? s.minX - w.p.x : w.p.x - s.maxX;
      if (Math.abs(edge) > 350) continue;
      const end: Side = vertical ? (w.sy < 0 ? 'n' : 's') : w.sx < 0 ? 'w' : 'e';
      const out: Side = vertical ? (w.sx < 0 ? 'e' : 'w') : w.sy < 0 ? 's' : 'n';
      if (s.kind === 'straight') {
        const m = cornerMouth({ end, out, depth: 0, steps: w.steps, by: 'winder' }, s.entry);
        Object.assign(s, { kind: 'l', entry: m.entry, turn: m.turn, cornerSteps: w.steps, flightWidth: Math.round(vertical ? s.maxX - s.minX : s.maxY - s.minY) });
      }
      if (vertical) Object.assign(s, w.sy < 0 ? { minY: w.cell.minY } : { maxY: w.cell.maxY });
      else Object.assign(s, w.sx < 0 ? { minX: w.cell.minX } : { maxX: w.cell.maxX });
      grown.push(s);
      break;
    }
  }
  return grown;
}

/** まだ階段になっていない回り段を、見えている段から階段にする。up・down = 文字の位置 */
export function stairsFromWinders(stairs: Stair[], winders: Winder[], level: number, marks: { up: Vec2[]; down: Vec2[] }): Stair[] {
  const added: Stair[] = [];
  for (const w of winders) {
    const { cell, lanes, p, sx, sy } = w;
    const vertical = lanes.y.len >= lanes.x.len;
    const box = union(cell, {
      minX: sx > 0 ? p.x - lanes.x.len : p.x,
      maxX: sx > 0 ? p.x : p.x + lanes.x.len,
      minY: sy > 0 ? p.y - lanes.y.len : p.y,
      maxY: sy > 0 ? p.y : p.y + lanes.y.len,
    });
    if ([...stairs, ...added].some((s) => overlap(s.minX, s.maxX, box.minX, box.maxX) > 100 && overlap(s.minY, s.maxY, box.minY, box.maxY) > 100)) continue;
    const dist = (t: Vec2) => Math.hypot(Math.max(0, box.minX - t.x, t.x - box.maxX), Math.max(0, box.minY - t.y, t.y - box.maxY));
    const near = [...marks.up.map((t) => ({ t, up: true })), ...marks.down.map((t) => ({ t, up: false }))].map((q) => ({ ...q, d: dist(q.t) })).filter((q) => q.d <= 900).sort((a, b) => a.d - b.d)[0];
    if (!near) continue;
    const end: Side = vertical ? (sy < 0 ? 'n' : 's') : sx < 0 ? 'w' : 'e';
    const out: Side = vertical ? (sx < 0 ? 'e' : 'w') : sy < 0 ? 's' : 'n';
    // 文字が長い列の先にあれば、そこが口。そうでなければ角の升（または短い脚）の側
    const past = vertical ? (sy < 0 ? near.t.y - box.maxY : box.minY - near.t.y) : sx < 0 ? near.t.x - box.maxX : box.minX - near.t.x;
    const far: Side = { n: 's', s: 'n', e: 'w', w: 'e' }[end] as Side;
    const m = cornerMouth({ end, out, depth: 0, steps: w.steps, by: 'winder' }, past > 0 ? far : out);
    added.push({
      id: `F${level}-S${stairs.length + added.length + 1}`,
      ...box,
      kind: 'l',
      turn: m.turn,
      entry: m.entry,
      goesUp: near.up,
      cornerSteps: w.steps,
      flightWidth: Math.round(vertical ? cell.maxX - cell.minX : cell.maxY - cell.minY),
    });
  }
  return added;
}
