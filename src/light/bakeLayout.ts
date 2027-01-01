/**
 * 焼き付けた光の画像（ライトマップ）の割付。スイッチ bakedLight。
 *
 * 同じ平面でつながっている面を 1 つの島にまとめ、島どうしを重ねずに 1 枚の画像へ並べる。
 *  - 島の中は 1 つの座標でつながるので、三角形の継ぎ目・壁の切れ目に線が出ない
 *  - 1m あたりの画素の数をそろえる（床・壁は細かく、天井は粗く）。島の間には余白を取る
 *  - 小さい面（家具の部材・曲面）は画像に入れず、部屋の中に並べた「光の点」から引く（bakedLight.ts）
 * 並べ方は、形だけで決まる（同じ形なら必ず同じ結果）。焼いた画像には、形から作った照合値を付ける（fingerprint）。
 */
import type { V3 } from './vec';

/** 焼く面を持つ部品（頂点は世界の座標。三角形ごとに 3 点ずつ。同じ点を共有しない） */
export interface BakePart {
  key: string;
  pos: Float32Array;
}

export interface BakeChart {
  /** 島の左下の点・横と縦の向き・法線（世界の座標、m） */
  o: V3;
  u: V3;
  v: V3;
  n: V3;
  /** 画像の中の位置（余白を含まない）と大きさ（画素） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 1m あたりの画素 */
  d: number;
}

export interface BakeLayout {
  width: number;
  height: number;
  charts: BakeChart[];
  /** 部品ごと: 頂点ごとの (u, v, 1)。画像に入れない面は (0, 0, 0) */
  uv: Float32Array[];
  /** 実際に使った 1m あたりの画素の倍率（入り切らないときに下げる） */
  scale: number;
}

/** 島の間の余白（画素）。縮小せずに 2 点の補間だけで読むので、2 画素あれば隣の島の光は混ざらない */
export const PAD = 3;
/** これより小さい島は画像に入れない（m²・m） */
const MIN_AREA = 0.04;
const MIN_SIDE = 0.06;

/** 1m あたりの画素。0 = 画像に入れない（ガラス・照明・光の帯・鏡・屋外） */
export function densityOf(key: string): number {
  const k = key.split(':')[0];
  if (/glass|water|mirror|cove|downlight|lamp|shade|cord|screen|leaf|wallTop|slab|shadowGap|handle|book|joint/i.test(k)) return 0;
  if (k.startsWith('int.ceiling')) return 25;
  if (k.startsWith('int.')) return 50;
  if (k === 'f.cabinet' || k === 'f.counter' || k === 'f.wood' || k === 'f.carcass') return 40;
  return 0;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

interface Tri {
  part: number;
  at: number;
  s0: number;
  s1: number;
  t0: number;
  t1: number;
  area: number;
}

/** 面の横と縦の向き。壁は「横・上」、床と天井は x・z */
function axes(n: V3): [V3, V3] {
  if (Math.abs(n[1]) > 0.999) return [[1, 0, 0], [0, 0, 1]];
  const l = Math.hypot(n[0], n[2]);
  const u: V3 = [-n[2] / l, 0, n[0] / l];
  return [u, cross(n, u).map((x) => x || 0) as V3];
}

export function layoutBake(parts: BakePart[], max = 2048, density: (key: string) => number = densityOf): BakeLayout {
  const uv = parts.map((p) => new Float32Array(p.pos.length));
  // 1) 同じ平面・同じ細かさの三角形を集める
  const planes = new Map<string, { n: V3; u: V3; v: V3; d: number; tris: Tri[] }>();
  parts.forEach((p, part) => {
    const d = density(p.key);
    if (!d) return;
    for (let at = 0; at < p.pos.length; at += 9) {
      const q = (i: number): V3 => [p.pos[at + i * 3], p.pos[at + i * 3 + 1], p.pos[at + i * 3 + 2]];
      const [a, b, c] = [q(0), q(1), q(2)];
      const cr = cross(sub(b, a), sub(c, a));
      const l = Math.hypot(...cr);
      if (l < 1e-9) continue;
      const n = cr.map((x) => Math.round((x / l) * 1000) / 1000 || 0) as V3;
      const off = Math.round(dot(n, a) * 1000);
      const key = `${n}|${off}|${d}`;
      let g = planes.get(key) ?? planes.get(`${n}|${off - 1}|${d}`) ?? planes.get(`${n}|${off + 1}|${d}`);
      if (!g) {
        const [u, v] = axes(n);
        planes.set(key, (g = { n, u, v, d, tris: [] }));
      }
      const s = [a, b, c].map((x) => dot(x, g.u));
      const t = [a, b, c].map((x) => dot(x, g.v));
      g.tris.push({ part, at, s0: Math.min(...s), s1: Math.max(...s), t0: Math.min(...t), t1: Math.max(...t), area: l / 2 });
    }
  });
  // 2) 平面の中で、触れ合う三角形を 1 つの島に
  const isles: { n: V3; u: V3; v: V3; d: number; tris: Tri[]; s0: number; s1: number; t0: number; t1: number }[] = [];
  for (const g of planes.values()) {
    const ts = [...g.tris].sort((a, b) => a.s0 - b.s0);
    const root = ts.map((_, i) => i);
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < ts.length; i++)
      for (let j = i + 1; j < ts.length && ts[j].s0 <= ts[i].s1 + 0.002; j++) if (ts[j].t0 <= ts[i].t1 + 0.002 && ts[j].t1 >= ts[i].t0 - 0.002) root[find(j)] = find(i);
    const by = new Map<number, (typeof isles)[number]>();
    ts.forEach((t, i) => {
      const r = find(i);
      const c = by.get(r);
      if (!c) by.set(r, { ...g, tris: [t], s0: t.s0, s1: t.s1, t0: t.t0, t1: t.t1 });
      else {
        c.tris.push(t);
        c.s0 = Math.min(c.s0, t.s0);
        c.s1 = Math.max(c.s1, t.s1);
        c.t0 = Math.min(c.t0, t.t0);
        c.t1 = Math.max(c.t1, t.t1);
      }
    });
    for (const c of by.values()) {
      const area = c.tris.reduce((s, t) => s + t.area, 0);
      const [short, long] = [Math.min(c.s1 - c.s0, c.t1 - c.t0), Math.max(c.s1 - c.s0, c.t1 - c.t0)];
      // 戸当たりのような「口の字の細い枠」は、外まわりは大きくても中が空いている。平均の幅で見て、細いものは画像に入れない
      if (area >= MIN_AREA && short >= MIN_SIDE && area / long >= MIN_SIDE) isles.push(c);
    }
  }
  // 3) 高い島から順に棚へ並べる。入り切らなければ、全体を少しずつ粗くする
  for (let scale = 1; ; scale *= 0.88) {
    const box = isles.map((c, i) => ({ c, i, w: Math.ceil((c.s1 - c.s0) * c.d * scale) + 1, h: Math.ceil((c.t1 - c.t0) * c.d * scale) + 1 }));
    box.sort((a, b) => b.h - a.h || b.w - a.w || a.i - b.i);
    const total = box.reduce((s, b) => s + (b.w + 2 * PAD) * (b.h + 2 * PAD), 0);
    const width = Math.min(max, Math.max(256, 2 ** Math.ceil(Math.log2(Math.sqrt(total)))));
    let x = 0;
    let y = 0;
    let row = 0;
    let ok = true;
    const at = box.map((b) => {
      if (b.w + 2 * PAD > width) ok = false;
      if (x + b.w + 2 * PAD > width) {
        x = 0;
        y += row;
        row = 0;
      }
      const r = { x: x + PAD, y: y + PAD };
      x += b.w + 2 * PAD;
      row = Math.max(row, b.h + 2 * PAD);
      return r;
    });
    const height = Math.ceil((y + row) / 4) * 4 || 4;
    if (!ok || height > max) {
      if (scale < 0.05) throw new Error('光の画像に面が入り切りません');
      continue;
    }
    const charts: BakeChart[] = box.map((b, k) => {
      const d = b.c.d * scale;
      // 画素の中心が島の端に乗る: 座標 s の画素は x + 0.5 + (s − s0)·d
      const o = b.c.u.map((_, i) => b.c.u[i] * b.c.s0 + b.c.v[i] * b.c.t0 + b.c.n[i] * 0) as V3;
      const p = parts[b.c.tris[0].part].pos;
      const t = b.c.tris[0].at;
      const off = dot([p[t], p[t + 1], p[t + 2]], b.c.n) - dot(o, b.c.n);
      const org = o.map((v, i) => v + b.c.n[i] * off) as V3;
      const ch = { o: org, u: b.c.u, v: b.c.v, n: b.c.n, x: at[k].x, y: at[k].y, w: b.w, h: b.h, d };
      for (const tr of b.c.tris)
        for (let i = 0; i < 3; i++) {
          const j = tr.at + i * 3;
          const q: V3 = [parts[tr.part].pos[j], parts[tr.part].pos[j + 1], parts[tr.part].pos[j + 2]];
          uv[tr.part][j] = (ch.x + 0.5 + (dot(q, ch.u) - b.c.s0) * d) / width;
          uv[tr.part][j + 1] = (ch.y + 0.5 + (dot(q, ch.v) - b.c.t0) * d) / height;
          uv[tr.part][j + 2] = 1;
        }
      return ch;
    });
    return { width, height, charts, uv, scale };
  }
}

/** 形と光の条件から作る照合値。1 つでも違えば、焼いた光は貼らない */
export function bakeFingerprint(parts: BakePart[], conditions: unknown): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  const add = (x: number) => {
    a = Math.imul(a ^ (x & 0xffff), 0x01000193);
    b = Math.imul(b ^ ((x >>> 8) + (x & 0xff)), 0x85ebca6b);
    b ^= b >>> 13;
  };
  const text = (s: string) => {
    for (let i = 0; i < s.length; i++) add(s.charCodeAt(i));
  };
  text(JSON.stringify(conditions));
  for (const p of parts) {
    text(p.key);
    add(p.pos.length);
    for (let i = 0; i < p.pos.length; i++) add(Math.round(p.pos[i] * 1000));
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
