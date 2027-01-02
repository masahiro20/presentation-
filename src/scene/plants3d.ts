/**
 * 近くの植栽（スイッチ realPlants）: 葉を 1 枚ずつ形で作る。
 *
 * 以前は、葉の絵を描いた 40cm〜1m の札を重ねていた。離れると木に見えるが、窓のすぐ外・外観の手前では、平たい絵に見える。
 * 葉は、中央の脈で少し折れた長さ 4〜8cm の面。裏表・向きごとに光の当たり方が変わり、影も葉の形で落ちる。
 * 遠くの木（街並みの奥）と、軽い表示（スマホ）は、これまでどおり札で描く。
 */
import * as THREE from 'three';
import type { MeshBuilder } from './meshBuilder';
import { LEAF_ATLAS } from '../styles/leafAtlas';

type V3 = THREE.Vector3;
type Rnd = () => number;
const UP = new THREE.Vector3(0, 1, 0);
const vec = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** 三角形をためる入れ物 */
class Tris {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  tri(a: V3, b: V3, c: V3, ua: [number, number], ub: [number, number], uc: [number, number]) {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.lengthSq() < 1e-16) return;
    n.normalize();
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) this.nor.push(n.x, n.y, n.z);
    this.uv.push(...ua, ...ub, ...uc);
  }
}

/** 葉の絵の区画（横 = 葉の種類、縦 = 明るさ。0 = 日の当たる外側、3 = 茂みの奥） */
const tile = (rnd: Rnd, tone: number) => {
  const col = Math.floor(rnd() * LEAF_ATLAS.cols);
  const row = Math.max(0, Math.min(LEAF_ATLAS.rows - 1, Math.round(tone + (rnd() - 0.5) * 1.1)));
  return (u: number, v: number): [number, number] => [(col + 0.04 + u * 0.92) / LEAF_ATLAS.cols, 1 - (row + 0.06 + v * 0.88) / LEAF_ATLAS.rows];
};

/** 葉 1 枚。at = 付け根、dir = 葉先の向き、face = 葉の表の向き */
function leaf(t: Tris, at: V3, dir: V3, face: V3, len: number, width: number, rnd: Rnd, tone: number) {
  const side = new THREE.Vector3().crossVectors(dir, face);
  if (side.lengthSq() < 1e-6) return;
  side.normalize();
  const up = new THREE.Vector3().crossVectors(side, dir).normalize();
  const P = (l: number, w: number, h: number) => at.clone().addScaledVector(dir, l * len).addScaledVector(side, w * width).addScaledVector(up, h * len);
  const uv = tile(rnd, tone);
  // 中央の脈に沿って少し折れ、先が垂れる
  const fold = 0.05 + rnd() * 0.05;
  const droop = 0.06 + rnd() * 0.12;
  const b = P(0, 0, 0);
  const m = P(0.5, 0, 0.02);
  const e = P(1, 0, -droop);
  for (const s of [1, -1]) {
    const p = P(0.3, s * 0.48, fold);
    const q = P(0.68, s * 0.36, fold * 0.7 - droop * 0.35);
    const [ub, um, ue, up_, uq] = [uv(0, 0.5), uv(0.5, 0.5), uv(1, 0.5), uv(0.3, 0.5 - s * 0.48), uv(0.68, 0.5 - s * 0.36)];
    if (s > 0) {
      t.tri(b, m, p, ub, um, up_);
      t.tri(p, m, q, up_, um, uq);
      t.tri(q, m, e, uq, um, ue);
    } else {
      t.tri(b, p, m, ub, up_, um);
      t.tri(p, q, m, up_, uq, um);
      t.tri(q, e, m, uq, ue, um);
    }
  }
}

/** 細い枝（三角の筒） */
function twig(t: Tris, a: V3, b: V3, r: number) {
  const d = b.clone().sub(a).normalize();
  const x = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? UP : vec(1)).normalize();
  const y = new THREE.Vector3().crossVectors(d, x);
  const ring = (c: V3, k: number) => [0, 1, 2].map((i) => c.clone().addScaledVector(x, Math.cos((i * 2 * Math.PI) / 3) * k).addScaledVector(y, Math.sin((i * 2 * Math.PI) / 3) * k));
  const p = ring(a, r);
  const q = ring(b, r * 0.5);
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    t.tri(p[i], p[j], q[j], [0, 0], [0.01, 0], [0.01, 0.1]);
    t.tri(p[i], q[j], q[i], [0, 0], [0.01, 0.1], [0, 0.1]);
  }
}

export interface SprayLook {
  /** 葉の長さ (m) */
  leaf: number;
  /** 長さに対する幅 */
  slim: number;
  /** 小枝の数・小枝 1 本の葉の数 */
  twigs: number;
  perTwig: number;
}
/** 株立ちの雑木（アオダモ・ヤマボウシ風）・常緑の庭木・低木 */
export const SPRAY: Record<'airy' | 'dense' | 'shrub', SprayLook> = {
  airy: { leaf: 0.066, slim: 0.46, twigs: 3, perTwig: 10 },
  dense: { leaf: 0.06, slim: 0.46, twigs: 4, perTwig: 9 },
  shrub: { leaf: 0.042, slim: 0.52, twigs: 6, perTwig: 8 },
};

/**
 * 枝先の葉のまとまり。q = 中心、size = 差し渡し（葉は中心から size × 0.7 の球の中に収まる）、out = 枝の伸びる向き
 */
export function leafSpray(mb: MeshBuilder, key: string, q: V3, size: number, out: V3, rnd: Rnd, look: SprayLook, tone = 1) {
  const t = new Tris();
  const w = new Tris();
  const limit = size * 0.7;
  const dir = out.lengthSq() > 1e-6 ? out.clone().normalize() : UP.clone();
  const root = q.clone().addScaledVector(dir, -size * 0.42);
  for (let k = 0; k < look.twigs; k++) {
    const d = dir
      .clone()
      .add(vec(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(1.5))
      .normalize();
    const L = size * (0.62 + rnd() * 0.36);
    const end = root.clone().addScaledVector(d, L);
    if (end.distanceTo(q) > limit) end.sub(q).setLength(limit * 0.92).add(q);
    twig(w, root, end, 0.0022 + size * 0.003);
    const axis = end.clone().sub(root).normalize();
    let side = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) < 0.95 ? UP : vec(1)).normalize();
    for (let i = 0; i < look.perTwig; i++) {
      const f = 0.22 + (0.78 * (i + 0.7)) / look.perTwig;
      const at = root.clone().lerp(end, f);
      side = side.clone().applyAxisAngle(axis, Math.PI + (rnd() - 0.5) * 1.3);
      // 葉は枝先の側へ 50〜60 度で出て、重みで少し下がる。表は空を向く
      const ld = side.clone().multiplyScalar(0.85).addScaledVector(axis, i === look.perTwig - 1 ? 1.6 : 0.6);
      ld.y -= 0.12 + rnd() * 0.25;
      ld.normalize();
      const face = vec((rnd() - 0.5) * 1.1, 1, (rnd() - 0.5) * 1.1);
      const len = look.leaf * (0.7 + rnd() * 0.55) * (0.8 + 0.35 * f);
      if (at.distanceTo(q) + len > limit + 0.02) at.sub(q).setLength(Math.max(0, limit - len)).add(q);
      leaf(t, at, ld, face, len, len * look.slim * (0.9 + rnd() * 0.25), rnd, tone);
    }
  }
  mb.batch(key, t);
  mb.batch('l.trunk', w);
}

/** 下草ひと株（ヤブラン・リュウノヒゲのような、根もとから弓なりに広がる細い葉）。s = 高さ */
export function grassTuft(mb: MeshBuilder, key: string, p: V3, s: number, rnd: Rnd) {
  const t = new Tris();
  const n = 46;
  for (let i = 0; i < n; i++) {
    const az = (i / n) * Math.PI * 2 * 5 + rnd();
    const o = vec(Math.cos(az), 0, Math.sin(az));
    const side = vec(-o.z, 0, o.x);
    const reach = s * (0.25 + rnd() * 0.85);
    const h = s * (0.65 + rnd() * 0.5);
    const wd = 0.0035 + rnd() * 0.003;
    const base = p.clone().addScaledVector(o, rnd() * s * 0.18);
    const at = (f: number) => base.clone().addScaledVector(o, reach * f * f).addScaledVector(UP, h * (1.7 * f - 0.95 * f * f));
    const uv = tile(rnd, 1.4 + rnd());
    let a = at(0);
    for (let k = 1; k <= 4; k++) {
      const b = at(k / 4);
      const w0 = wd * (1 - ((k - 1) / 4) ** 2);
      const w1 = wd * (1 - (k / 4) ** 2);
      const [a0, a1, b0, b1] = [a.clone().addScaledVector(side, -w0), a.clone().addScaledVector(side, w0), b.clone().addScaledVector(side, -w1), b.clone().addScaledVector(side, w1)];
      const [u0, u1] = [(k - 1) / 4, k / 4];
      t.tri(a0, a1, b1, uv(u0, 0.3), uv(u0, 0.7), uv(u1, 0.7));
      t.tri(a0, b1, b0, uv(u0, 0.3), uv(u1, 0.7), uv(u1, 0.3));
      a = b;
    }
  }
  mb.batch(key, t);
}

/** 低木ひと株。s = 差し渡し。丸い茂みの表面に葉のまとまりを並べる */
export function bush(mb: MeshBuilder, key: string, p: V3, s: number, rnd: Rnd) {
  // 芯: 茂みの奥の暗がり（向こうが透けて、葉が宙に浮いて見えるのを防ぐ）
  mb.sphere('l.hedge', p.clone().add(vec(0, s * 0.24, 0)), s * 0.23, 10, 0.95);
  const n = Math.round(18 + s * 24);
  for (let i = 0; i < n; i++) {
    // 黄金角で、上半分の球に均等に
    const y = 1 - (i + 0.5) / n;
    const r = Math.sqrt(1 - y * y);
    const az = i * 2.39996 + rnd() * 0.4;
    const o = vec(Math.cos(az) * r, y, Math.sin(az) * r);
    const k = 0.55 + rnd() * 0.5;
    leafSpray(mb, key, p.clone().add(vec(o.x * s * 0.42 * k, s * (0.14 + 0.5 * y * k), o.z * s * 0.42 * k)), s * 0.34, o, rnd, SPRAY.shrub, 2.4 - 1.8 * y);
  }
}

/** 幹・枝を、曲がりのある細い筒で a から伸ばす。戻り値は通った点 */
function limb(mb: MeshBuilder, a: V3, dir: V3, len: number, r0: number, r1: number, bend: number, rnd: Rnd): { at: (f: number) => V3; dir: V3 } {
  const n = 4;
  const pts = [a.clone()];
  const d = dir.clone().normalize();
  for (let i = 1; i <= n; i++) {
    d.add(vec((rnd() - 0.5) * bend, rnd() * bend * 0.5, (rnd() - 0.5) * bend)).normalize();
    pts.push(pts[i - 1].clone().addScaledVector(d, len / n));
  }
  for (let i = 0; i < n; i++) {
    const r = (f: number) => r0 + (r1 - r0) * f;
    mb.tube('l.trunk', pts[i], pts[i + 1], r(i / n), r((i + 1) / n), r0 > 0.02 ? 9 : 5);
  }
  return { at: (f) => pts[Math.min(n - 1, Math.floor(f * n))].clone().lerp(pts[Math.min(n, Math.floor(f * n) + 1)], f * n - Math.min(n - 1, Math.floor(f * n))), dir: d };
}

/** 隣家の庭木 1 本（1 本立ちの落葉樹。高さ h）。樹冠は半径 0.3h ほどのゆるい楕円 */
export function gardenTree(mb: MeshBuilder, key: string, p: V3, h: number, rnd: Rnd) {
  const r = 0.011 * h + 0.016;
  const trunk = limb(mb, p, vec((rnd() - 0.5) * 0.12, 1, (rnd() - 0.5) * 0.12), h * 0.62, r, r * 0.55, 0.1, rnd);
  const c = p.clone().addScaledVector(UP, h * 0.66);
  const [rx, ry] = [h * 0.27, h * 0.31];
  /** 樹冠の中での奥まり（0 = 表面、1 = 芯） */
  const depth = (q: V3) => Math.max(0, 1 - Math.hypot((q.x - c.x) / rx, (q.y - c.y) / ry, (q.z - c.z) / rx));
  const put = (q: V3, o: V3) => leafSpray(mb, key, q, 0.4 + rnd() * 0.16, o, rnd, SPRAY.dense, 0.3 + 3.4 * depth(q) + (q.y < c.y ? 0.6 : 0));
  const nMain = 9;
  for (let i = 0; i < nMain; i++) {
    const f = 0.42 + (0.58 * i) / (nMain - 1);
    const a = trunk.at(Math.min(0.999, f));
    const az = i * 2.39996 + rnd() * 0.5;
    const rise = 0.35 + f * 0.9;
    const d = vec(Math.cos(az), rise, Math.sin(az)).normalize();
    // 樹冠の表面までの長さ
    let len = 0.2;
    while (len < h && Math.hypot((a.x + d.x * len - c.x) / rx, (a.y + d.y * len - c.y) / ry, (a.z + d.z * len - c.z) / rx) < 0.92) len += 0.05;
    len *= 0.82 + rnd() * 0.2;
    const main = limb(mb, a, d, len, r * 0.42, r * 0.12, 0.28, rnd);
    for (let k = 0; k < 6; k++) {
      const g = 0.3 + (0.7 * k) / 5;
      const b = main.at(Math.min(0.999, g));
      const o = d.clone().add(vec((rnd() - 0.5) * 2, (rnd() - 0.2) * 1.1, (rnd() - 0.5) * 2)).normalize();
      const sub = limb(mb, b, o, h * (0.09 + rnd() * 0.06), r * 0.13, r * 0.06, 0.4, rnd);
      for (const e of [0.35, 0.75, 1]) put(sub.at(Math.min(0.999, e)).add(vec((rnd() - 0.5) * 0.2, (rnd() - 0.4) * 0.16, (rnd() - 0.5) * 0.2)), sub.dir);
    }
    put(main.at(0.999), main.dir);
  }
}
