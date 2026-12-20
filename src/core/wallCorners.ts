/**
 * 壁の角・継ぎ目の閉じ直し。
 *
 * 3D の壁は、壁芯（a→b）に厚みを付けた箱を 1 本ずつ立て、「ほかの壁につながっている端」（joinedA/B）は小口の面を張らない。
 * 読み取りの最初（parser/assemble.ts の joinWalls）で角は閉じているが、そのあとに分けた壁（内壁 → 外壁の切り替え）や
 * 補った外壁（parser/envelope.ts）、上下階の面をそろえて動かした壁は、端が角の手前（壁芯の交点、あるいはその少し手前）で
 * 止まったままになる。すると角の四角が欠け、小口の無い箱の中をのぞき込む形になって、外観・夜景・内観に床から軒までの
 * 縦の筋（向こうが見える・夜は室内の光が漏れる）が出ていた。
 *
 * ここでは、壁の分割・補い・移動がすべて済んだあとに、直交する壁の取り合いを 1 回閉じ直す:
 *  - 端点が 1 点に集まる 2 本（L 字）: 厚みの違いに関係なく、どちらも相手の向こう側の面まで延ばす（角の四角を両方の箱で埋める）。
 *    ただし間仕切りは外壁の壁芯まで（角の四角は外壁の箱が埋める）
 *  - 通っている壁に突き当たる壁（T 字）: 端が相手の箱に届いていなければ、相手の壁芯まで延ばす
 *  - 同じ通りで厚みが替わる継ぎ目（内壁 130 → 外壁 160 など）に直交する壁が取り付く所: 厚い方と直交する壁で角の四角を作り、
 *    薄い方はその中で止める（厚い方の小口が、薄い方の脇に細くのぞかないように）
 * 直交する壁は延ばすだけで、縮めない・動かさない。R 壁の弦は触らない（3D で曲面としてつなぐ）。
 * 斜めの壁（直角から 3° 以上）は延ばさない（外側の角のくさびは 3D で丸柱が埋める）。ただし、端の角が取り付く壁の向こう側の面から
 * 飛び出しているときだけ、面まで引っ込める（飛び出した小口が、外壁の面に細い縦の帯になって見えるので）。
 * 何度かけても同じ結果になる（読み取りの最後と、3D に立てる直前の両方でかける）。
 */
import { isArcChord } from './arcWalls';
import { pointInPolygon } from './geometry';
import { isExteriorWorks, isSeparateGarage, type Floor, type Opening, type Room, type Vec2, type Wall } from './types';

/** 直角とみなす範囲（内積）。3° まで */
const ORTHO = 0.0524;

interface End {
  wi: number;
  end: 'a' | 'b';
}

interface Geo {
  w: Wall;
  L: number;
  ux: number;
  uy: number;
  h: number;
  /** 取り合いの相手にする壁か（柱の印ほどの短い壁・R 壁の弦は相手にしない） */
  ok: boolean;
}

function geoOf(w: Wall): Geo {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const ux = L > 0 ? (w.b.x - w.a.x) / L : 1;
  const uy = L > 0 ? (w.b.y - w.a.y) / L : 0;
  return { w, L, ux, uy, h: w.thickness / 2, ok: L >= Math.max(220, w.thickness * 1.6) && !isArcChord(w) };
}

/** 端の点と、壁の外へ向かう向き */
function endOf(g: Geo, end: 'a' | 'b'): { e: Vec2; dx: number; dy: number } {
  return end === 'a' ? { e: g.w.a, dx: -g.ux, dy: -g.uy } : { e: g.w.b, dx: g.ux, dy: g.uy };
}

interface Partner {
  g: Geo;
  /** 壁芯の交点 */
  X: Vec2;
  /** 端から交点までの距離（＋ = 端が交点の手前） */
  s: number;
  /** 相手はこの取り合いで終わっているか（どちらの端か）。通っていれば null */
  vEnd: 'a' | 'b' | null;
}

function partnersOf(gs: Geo[], wi: number, end: 'a' | 'b'): Partner[] {
  const g = gs[wi];
  const { e, dx, dy } = endOf(g, end);
  const out: Partner[] = [];
  for (let j = 0; j < gs.length; j++) {
    if (j === wi) continue;
    const v = gs[j];
    if (!v.ok) continue;
    if (Math.abs(g.ux * v.ux + g.uy * v.uy) > ORTHO) continue;
    // w の壁芯（e + d·s）と v の壁芯の交点
    const den = dx * -v.uy + dy * v.ux; // d · n_v
    if (Math.abs(den) < 0.5) continue;
    const s = ((v.w.a.x - e.x) * -v.uy + (v.w.a.y - e.y) * v.ux) / den;
    if (s < -(v.h + 5) || s > v.h + g.w.thickness + 60) continue;
    const X = { x: e.x + dx * s, y: e.y + dy * s };
    const tv = (X.x - v.w.a.x) * v.ux + (X.y - v.w.a.y) * v.uy;
    const tol = g.h + 40;
    if (tv < -tol || tv > v.L + tol) continue;
    const vEnd = tv < tol && tv <= v.L / 2 ? 'a' : tv > v.L - tol && tv > v.L / 2 ? 'b' : null;
    out.push({ g: v, X, s, vEnd });
  }
  return out;
}

/** 同じ通りで、取り合いの向こう側へ続く壁のうち、いちばん厚いものの半厚（無ければ 0） */
function continuationHalf(gs: Geo[], wi: number, end: 'a' | 'b', X: Vec2): number {
  const g = gs[wi];
  const { dx, dy } = endOf(g, end);
  let best = 0;
  for (let j = 0; j < gs.length; j++) {
    if (j === wi) continue;
    const v = gs[j];
    if (!v.ok) continue;
    if (Math.abs(g.ux * v.uy - g.uy * v.ux) > ORTHO) continue;
    // 同じ通り（壁芯のずれが薄い方の半厚まで）
    const off = Math.abs((v.w.a.x - X.x) * -dy + (v.w.a.y - X.y) * dx);
    if (off > Math.min(g.h, v.h)) continue;
    // v の両端の、取り合いから先（d の向き）への距離
    const ta = (v.w.a.x - X.x) * dx + (v.w.a.y - X.y) * dy;
    const tb = (v.w.b.x - X.x) * dx + (v.w.b.y - X.y) * dy;
    const near = Math.min(ta, tb);
    const far = Math.max(ta, tb);
    // 取り合いの近くから始まり、先へ延びている
    if (far < 200 || near > g.w.thickness + 60 || near < -(g.w.thickness + 60)) continue;
    best = Math.max(best, v.h);
  }
  return best;
}

/**
 * 斜めに取り付く端が、相手の壁の向こう側の面から飛び出している長さ（壁芯に沿って引っ込める長さ。飛び出していなければ 0）。
 * 端の小口の 2 つの角のうち、相手の向こう側へ出ている方が、ちょうど相手の面に乗る所まで
 */
function diagonalOvershoot(gs: Geo[], wi: number, end: 'a' | 'b'): number {
  const g = gs[wi];
  const { e, dx, dy } = endOf(g, end);
  const far = end === 'a' ? g.w.b : g.w.a;
  let best = 0;
  for (let j = 0; j < gs.length; j++) {
    if (j === wi) continue;
    const v = gs[j];
    if (!v.ok) continue;
    const dot = Math.abs(g.ux * v.ux + g.uy * v.uy);
    // 直交・平行（3° まで）は、上の閉じ直しの領分
    if (dot <= ORTHO || dot >= Math.sqrt(1 - ORTHO * ORTHO)) continue;
    // v の壁芯からの距離（壁の胴体のある側を ＋ にする）
    const off = (p: Vec2) => -(p.x - v.w.a.x) * v.uy + (p.y - v.w.a.y) * v.ux;
    const sg = off(far) > 0 ? 1 : -1;
    if (Math.abs(off(far)) < v.h + 1) continue; // 胴体が相手の箱から出ていない（重なって並ぶ壁）
    const run = Math.abs(dx * -v.uy + dy * v.ux); // 壁芯に沿って 1 進むと、相手の壁芯から離れる長さ
    const half = Math.abs(g.uy * v.uy + g.ux * v.ux) * g.h; // 小口の角が、端の中心より向こうへ出る長さ
    const out = -(sg * off(e) - half) - v.h; // 向こう側の面から出ている長さ
    if (out < 0.5) continue;
    const back = out / run;
    if (back > g.w.thickness + v.w.thickness || g.L - back < Math.max(220, g.w.thickness * 1.6)) continue;
    // 引っ込めた端が、相手の壁の長さの範囲にあること（相手の端より先で交わる壁は別の話）
    const tv = (e.x - dx * back - v.w.a.x) * v.ux + (e.y - dy * back - v.w.a.y) * v.uy;
    if (tv < -g.h || tv > v.L + g.h) continue;
    best = Math.max(best, back);
  }
  return best;
}

/**
 * 直交する壁の角・継ぎ目を閉じ直す。変える所が無ければ同じ Floor を返す（書き換えない）。
 * 手前で大きく止まっていた端は、延ばして初めて相手から「取り合う壁」と分かるので、変わらなくなるまで（多くて 4 回）かける
 */
export function closeWallCorners<T extends Pick<Floor, 'walls' | 'openings'>>(f: T): T {
  let cur = bridgeCollinearGaps(f);
  for (let i = 0; i < 4; i++) {
    const next = closeOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/** 外壁のこの端に、同じ通り・同じ厚み（差 20mm まで）の外壁の端が突き合い（重ねたぶんまで）、その先へ続いているか */
function abutsInLine(gs: Geo[], wi: number, end: 'a' | 'b'): boolean {
  const g = gs[wi];
  if (!g.w.exterior) return false;
  const { e, dx, dy } = endOf(g, end);
  return gs.some((v, j) => {
    if (j === wi || !v.ok || !v.w.exterior || Math.abs(v.w.thickness - g.w.thickness) > 20) return false;
    if (Math.abs(g.ux * v.uy - g.uy * v.ux) > 0.0175) return false;
    return ([['a', v.w.a, v.w.b], ['b', v.w.b, v.w.a]] as const).some(([, q, far]) => {
      // 相手の端が、この端のところ（重ねたぶん手前まで）にあり、相手の胴体はこの端より先へ続く
      const along = (q.x - e.x) * dx + (q.y - e.y) * dy;
      const side = Math.abs((q.x - e.x) * -dy + (q.y - e.y) * dx);
      return side < 30 && along > -(2 * BRIDGE_LAP + 3) && along < 2 && (far.x - e.x) * dx + (far.y - e.y) * dy > 100;
    });
  });
}

/** これ未満の同じ通りの外壁の切れ目は、両側から延ばしてつなぐ（半間。これ以上は車庫の開いた面・通り抜けとして残す） */
const BRIDGE_MAX = 455;
/** つないだ 2 本を重ねる長さ（片側、mm） */
const BRIDGE_LAP = 5;

/**
 * 同じ通りの外壁が、半間未満だけ切れている所をつなぐ（向きは問わない。斜めの壁でも）。
 * 読み取りで外壁が間仕切りの取り付く所で 2 本に分かれ、間の短い 1 本が落ちると、外壁に床から軒までの切れ目が残る
 * （外から室内が、室内から空が見える）。直交の取り合いの閉じ直しは、直交する相手のいない斜めの壁の切れ目を拾えない。
 * 外壁どうし・平行（1° まで）・壁芯のずれが 30mm まで・厚みの差が 20mm まで・向かい合う端の間が 5mm〜半間未満のとき、
 * 両側から半分ずつ延ばして切れ目の中ほどで突き合わせる。R 壁の弦・柱の印ほどの短い壁は相手にしない
 */
function bridgeCollinearGaps<T extends Pick<Floor, 'walls' | 'openings'>>(f: T): T {
  const gs = f.walls.map(geoOf);
  const grow = new Map<string, { a: number; b: number }>();
  const put = (id: string, end: 'a' | 'b', d: number) => {
    const cur = grow.get(id) ?? { a: 0, b: 0 };
    cur[end] = Math.max(cur[end], d);
    grow.set(id, cur);
  };
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (!g.ok || !g.w.exterior) continue;
    for (const end of ['a', 'b'] as const) {
      const { e, dx, dy } = endOf(g, end);
      let best: { j: number; vEnd: 'a' | 'b'; gap: number } | null = null;
      for (let j = 0; j < gs.length; j++) {
        if (j === i) continue;
        const v = gs[j];
        if (!v.ok || !v.w.exterior || Math.abs(v.w.thickness - g.w.thickness) > 20) continue;
        if (Math.abs(g.ux * v.uy - g.uy * v.ux) > 0.0175) continue;
        for (const ve of ['a', 'b'] as const) {
          const q = ve === 'a' ? v.w.a : v.w.b;
          const along = (q.x - e.x) * dx + (q.y - e.y) * dy;
          const side = Math.abs((q.x - e.x) * -dy + (q.y - e.y) * dx);
          if (side > 30 || along < 5 || along >= BRIDGE_MAX) continue;
          // 相手の胴体は、この端から先（切れ目の向こう）へ延びていること
          const far = ve === 'a' ? v.w.b : v.w.a;
          if ((far.x - e.x) * dx + (far.y - e.y) * dy <= along) continue;
          if (!best || along < best.gap) best = { j, vEnd: ve, gap: along };
        }
      }
      // 切れ目の中に、ほかの外壁の箱が入っていれば（もうふさがっていれば）触らない
      if (!best) continue;
      const gap = best.gap;
      const mid = { x: e.x + dx * (gap / 2), y: e.y + dy * (gap / 2) };
      const covered = gs.some((v, k) => k !== i && k !== best!.j && v.ok && v.w.exterior && clip(v, mid, { x: mid.x + 1e-3, y: mid.y }, 1));
      if (covered) continue;
      // 突き合わせの面が 1 枚に重なると、夜にその継ぎ目から細く光が漏れる（面の継ぎ目のひび）ので、5mm ずつ重ねる
      put(g.w.id, end, gap / 2 + BRIDGE_LAP);
    }
  }
  if (!grow.size) return f;
  const shift = new Map<string, number>();
  const walls = f.walls.map((w, i) => {
    const gr = grow.get(w.id);
    if (!gr) return w;
    const g = gs[i];
    const a = gr.a ? { x: w.a.x - g.ux * gr.a, y: w.a.y - g.uy * gr.a } : w.a;
    const b = gr.b ? { x: w.b.x + g.ux * gr.b, y: w.b.y + g.uy * gr.b } : w.b;
    if (gr.a) shift.set(w.id, gr.a);
    return { ...w, a, b, ...(gr.a ? { joinedA: true } : {}), ...(gr.b ? { joinedB: true } : {}) };
  });
  const openings = shift.size ? f.openings.map((o: Opening) => (shift.has(o.wallId) ? { ...o, t0: o.t0 + shift.get(o.wallId)!, t1: o.t1 + shift.get(o.wallId)! } : o)) : f.openings;
  return { ...f, walls, openings };
}

function closeOnce<T extends Pick<Floor, 'walls' | 'openings'>>(f: T): T {
  const gs = f.walls.map(geoOf);
  // 端ごとの「延ばす長さ」を先に全部決めてから動かす（途中で動かすと、あとの壁の判定が変わる）
  const grow = new Map<string, { a: number; b: number }>();
  for (let wi = 0; wi < gs.length; wi++) {
    const g = gs[wi];
    if (!g.ok) continue;
    for (const end of ['a', 'b'] as const) {
      // 同じ通り・同じ厚みの外壁と端どうしで突き合っている端（つないだ切れ目）は、もう閉じている（延ばすと重なってちらつく）
      if (abutsInLine(gs, wi, end)) continue;
      const ps = partnersOf(gs, wi, end);
      if (!ps.length) {
        // 直交する相手が無い端: 斜めに取り付いて相手の面から飛び出していれば、面まで引っ込める（－ = 縮める）
        const back = diagonalOvershoot(gs, wi, end);
        if (back > 0.5) {
          const cur = grow.get(g.w.id) ?? { a: 0, b: 0 };
          cur[end] = -back;
          grow.set(g.w.id, cur);
        }
        continue;
      }
      // いちばん近い交点の取り合いだけを見る（少し先の別の壁は別の取り合い）
      const s0 = ps.reduce((m, p) => (Math.abs(p.s) < Math.abs(m.s) ? p : m), ps[0]);
      const here = ps.filter((p) => Math.hypot(p.X.x - s0.X.x, p.X.y - s0.X.y) <= Math.max(g.h, p.g.h, s0.g.h) + 20);
      const through = here.filter((p) => p.vEnd === null);
      let add = 0;
      if (through.length) {
        // T 字: 相手の箱に届いていなければ（面との間が 1mm 以上あいていれば）壁芯まで。面に付いている・中に入っている端は触らない
        const p = through.reduce((m, q) => (q.g.h > m.g.h ? q : m), through[0]);
        if (p.s > p.g.h + 1) add = p.s;
      } else {
        // 相手はみなここで終わる。向かい合う同じ厚みの 2 本（同じ通りで突き合わせ）は、通っている 1 本として扱う
        const ending = here;
        const d = endOf(g, end);
        const sideOf = (p: Partner) => {
          const o = p.vEnd === 'a' ? p.g.w.b : p.g.w.a; // 相手の遠い方の端
          return (o.x - p.X.x) * -d.dy + (o.y - p.X.y) * d.dx > 0 ? 1 : -1;
        };
        const plus = ending.filter((p) => sideOf(p) > 0);
        const minus = ending.filter((p) => sideOf(p) < 0);
        const hMax = (list: Partner[]) => list.reduce((m, p) => Math.max(m, p.g.h), 0);
        const pair = plus.length > 0 && minus.length > 0 && Math.abs(hMax(plus) - hMax(minus)) < 0.5;
        const hp = hMax(ending);
        const hc = continuationHalf(gs, wi, end, s0.X);
        if (hc >= g.h - 0.5) {
          // 同じ通りの先に同じ厚み以上の壁が続く: 壁芯の交点で突き合わせる（手前で止まっていれば）
          if (s0.s > 0.5) add = s0.s;
        } else if (pair) {
          // T 字と同じ（通っている 1 本に突き当たる）: 相手の箱に届いていなければ壁芯まで
          if (s0.s > hp + 1) add = s0.s;
        } else {
          // L 字（先に続く壁が無い・薄い）: 相手の向こう側の面まで
          const want = s0.s + hp;
          if (want > 0.5) add = want;
        }
      }
      // 間仕切りは、外壁の壁芯より先へは延ばさない（外面のすぐ裏まで来ると、外から細い縦の点線に透ける。3D の trimInteriorEnds と同じ決まり）。
      // 角の四角は、間仕切りの向こう側の面まで延びる外壁の箱が埋める
      if (add > 0 && !g.w.exterior && here.some((p) => p.g.w.exterior)) add = Math.min(add, Math.max(0, s0.s));
      if (add > 0.5) {
        const cur = grow.get(g.w.id) ?? { a: 0, b: 0 };
        cur[end] = add;
        grow.set(g.w.id, cur);
      }
    }
  }
  if (!grow.size) return f;
  const shift = new Map<string, number>();
  const walls = f.walls.map((w, i) => {
    const gr = grow.get(w.id);
    if (!gr) return w;
    const g = gs[i];
    const a = gr.a ? { x: w.a.x - g.ux * gr.a, y: w.a.y - g.uy * gr.a } : w.a;
    const b = gr.b ? { x: w.b.x + g.ux * gr.b, y: w.b.y + g.uy * gr.b } : w.b;
    if (gr.a) shift.set(w.id, gr.a);
    return { ...w, a, b, ...(gr.a ? { joinedA: true } : {}), ...(gr.b ? { joinedB: true } : {}) };
  });
  // 開口の位置は a 点からの距離なので、a 側を延ばした（引っ込めた）壁はそのぶん送る
  const openings = shift.size ? f.openings.map((o: Opening) => (shift.has(o.wallId) ? { ...o, t0: o.t0 + shift.get(o.wallId)!, t1: o.t1 + shift.get(o.wallId)! } : o)) : f.openings;
  return { ...f, walls, openings };
}

/**
 * 壁の a 点が、壁芯に沿って外へ動いた長さ（＋ = a 側を延ばした）。開口・庇のように「a 点からの距離」で持つ物に足す
 */
export function startShift(before: Wall | undefined, after: Wall | undefined): number {
  if (!before || !after || before === after) return 0;
  const L = Math.hypot(after.b.x - after.a.x, after.b.y - after.a.y);
  if (L < 1) return 0;
  return ((before.a.x - after.a.x) * (after.b.x - after.a.x) + (before.a.y - after.a.y) * (after.b.y - after.a.y)) / L;
}

/**
 * 点 p のあたりで、この壁は腰壁・手すり・手すり壁になりうるか（ほかの壁の小口を隠す物に数えない）。
 * 3D は、バルコニー・吹抜に面する区間だけを手すり壁・手すりに切り替えるので、壁ごとではなく場所ごとに見る
 */
function isLowWallAt(f: Pick<Floor, 'rooms'>, g: Geo, p: Vec2): boolean {
  const w = g.w;
  if (w.topMm != null) return true;
  // p を壁芯へ落とした点（端からは少し内へ入れる: 端は部屋の境の上にあって、どちらの部屋か決まらない）
  const m = Math.min(150, g.L / 2);
  const t = Math.max(m, Math.min(g.L - m, (p.x - w.a.x) * g.ux + (p.y - w.a.y) * g.uy));
  const cx = w.a.x + g.ux * t;
  const cy = w.a.y + g.uy * t;
  const side = (sg: 1 | -1): Room | undefined => {
    const q = { x: cx - g.uy * sg * (g.h + 80), y: cy + g.ux * sg * (g.h + 80) };
    return f.rooms.find((r) => pointInPolygon(q, r.polygon));
  };
  const rp = side(1);
  const rm = side(-1);
  const indoor = (r: Room | undefined) => !!r && !(r.type === 'balcony' || r.type === 'porch' || isExteriorWorks(r.type) || isSeparateGarage(r));
  // バルコニーの縁（両側とも屋外）は手すり壁、吹抜の縁（片側だけ吹抜の間仕切り）は手すり・腰壁になりうる
  if ((rp?.type === 'balcony' || rm?.type === 'balcony') && !indoor(rp) && !indoor(rm)) return true;
  if (!w.exterior && (rp?.type === 'void') !== (rm?.type === 'void')) return true;
  return false;
}

/** 腰壁・手すり・手すり壁になりうる壁の id（壁の中ほどで見る。外形の検査で「床から軒までの壁」だけを見るときに外す） */
export function lowWallIds(f: Pick<Floor, 'walls' | 'rooms'>): Set<string> {
  return new Set(
    f.walls
      .filter((w) => {
        const g = geoOf(w);
        return isLowWallAt(f, g, { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 });
      })
      .map((w) => w.id),
  );
}

/** 線分 p→q のうち、壁の箱（tol だけ広げる）の中にある区間 */
function clip(g: Geo, p: Vec2, q: Vec2, tol: number): [number, number] | null {
  const len = Math.hypot(q.x - p.x, q.y - p.y);
  if (len < 1e-6) return null;
  let s0 = 0;
  let s1 = len;
  const cut = (v0: number, v1: number, lo: number, hi: number): boolean => {
    const d = (v1 - v0) / len;
    if (Math.abs(d) < 1e-9) return v0 >= lo && v0 <= hi;
    let a = (lo - v0) / d;
    let c = (hi - v0) / d;
    if (a > c) [a, c] = [c, a];
    s0 = Math.max(s0, a);
    s1 = Math.min(s1, c);
    return s1 > s0;
  };
  const al = (pt: Vec2) => (pt.x - g.w.a.x) * g.ux + (pt.y - g.w.a.y) * g.uy;
  const of = (pt: Vec2) => -(pt.x - g.w.a.x) * g.uy + (pt.y - g.w.a.y) * g.ux;
  if (!cut(al(p), al(q), -tol, g.L + tol)) return null;
  if (!cut(of(p), of(q), -g.h - tol, g.h + tol)) return null;
  return [s0, s1];
}

/** これより広く小口がのぞいていたら、小口の面を張る（mm） */
const EXPOSED_MIN = 3;

/**
 * 壁の端の小口を張るかどうか（joinedA/B）を、実際の形から決め直す。
 * 「つながっている」とされた端でも、小口がほかの壁の箱に隠れきっていなければ（3mm 以上のぞいていれば）小口を張る。
 * 小口の無い箱は中が素通しに見えるので、角・継ぎ目が閉じきっていない図面でも、向こうが見える・光が漏れることは無くなる。
 * 逆に、ほかの壁の中に隠れきった端は小口を張らない（同じ面に 2 枚重なってちらつくのを避ける）。
 * R 壁の弦は触らない。変える所が無ければ同じ Floor を返す
 */
export function sealWallEnds<T extends Pick<Floor, 'walls' | 'rooms'>>(f: T): T {
  const gs = f.walls.map(geoOf);
  let changed = false;
  const walls = f.walls.map((w, i) => {
    const g = gs[i];
    if (g.L < 1 || isArcChord(w)) return w;
    const buried = (end: 'a' | 'b'): boolean => {
      const e = end === 'a' ? w.a : w.b;
      const lowSelf = isLowWallAt(f, g, e);
      const p = { x: e.x + g.uy * g.h, y: e.y - g.ux * g.h };
      const q = { x: e.x - g.uy * g.h, y: e.y + g.ux * g.h };
      const iv: [number, number][] = [];
      for (let j = 0; j < gs.length; j++) {
        if (j === i) continue;
        const v = gs[j];
        // 柱の印ほどの短い壁は 3D で省くことがあるので、隠す物に数えない
        if (v.L < Math.max(220, v.w.thickness * 1.6) && !isArcChord(v.w)) continue;
        const c = clip(v, p, q, 1);
        // 腰壁・手すり壁は、天井まで・軒までの壁の小口を隠せない
        if (c && (lowSelf || !isLowWallAt(f, v, e))) iv.push(c);
      }
      iv.sort((x, y) => x[0] - y[0]);
      let cur = 0;
      for (const [s0, s1] of iv) {
        if (s0 - cur >= EXPOSED_MIN) return false;
        cur = Math.max(cur, s1);
      }
      return w.thickness - cur < EXPOSED_MIN;
    };
    const ja = buried('a');
    const jb = buried('b');
    if (!!w.joinedA === ja && !!w.joinedB === jb) return w;
    changed = true;
    return { ...w, joinedA: ja, joinedB: jb };
  });
  return changed ? { ...f, walls } : f;
}
