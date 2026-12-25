/**
 * 想定の街並みの描画: 割り付け（plan.ts）→ 素材ごとに 1 つにまとめた形と、同じ形の並び（InstancedMesh）。
 * 描画回数は素材の数だけ（建物が何棟でも増えない）。すべて userData.noShadow = true・townAssumed = true（解析の遮蔽物には入らない印）
 */
import * as THREE from 'three';
import { buildPlanCar, PLAN_CAR_KEY } from '../scene/planCar3d';
import { MeshBuilder } from '../scene/meshBuilder';
import { leafCardTexture } from '../styles/textures';
import { boundRect, clamp, drain, hashSeed, rectPoint, rng, ringSigned, inRing } from './geom';
import { hexRgb, shade, type Box, type HouseLook, type Pent, type RoofPiece } from './house';
import { blankPhoto, readPhoto } from './photoRead';
import { groundMap } from './ground';
import { siteGap } from './street';
import type { Patch } from './lots';
import type { TownPlan } from './plan';
import { FIELD_SPAN, blockMaterial, farGroundMaterial, glassMaterial, groundMaterial, guardedDepthMaterial, leafMaterial, paintMaterial, roofMaterial, siteGuard, wireMaterial, type GroundTextures, type SiteGuard } from './shade';
import { wallSkin, yardSkin } from './surfaces';
import type { Ridge } from './fields';
import type { EN, Photo, TownInput } from './types';

type P3 = [number, number, number];

/** 頂点をためる入れ物（伸びる Float32Array） */
class Store {
  a: Float32Array;
  n = 0;
  constructor(readonly size: number) {
    this.a = new Float32Array(size * 3 * 2048);
  }
  room(k: number) {
    if (this.n + k <= this.a.length) return;
    const b = new Float32Array(this.a.length * 2);
    b.set(this.a);
    this.a = b;
  }
  push2(x: number, y: number) {
    this.room(2);
    this.a[this.n++] = x;
    this.a[this.n++] = y;
  }
  push3(x: number, y: number, z: number) {
    this.room(3);
    this.a[this.n++] = x;
    this.a[this.n++] = y;
    this.a[this.n++] = z;
  }
  attr() {
    return new THREE.BufferAttribute(this.a.slice(0, this.n), this.size);
  }
}

const linear = new Map<string, P3>();
/** 色（#rrggbb）→ 線形の RGB */
export function lin(hex: string): P3 {
  let v = linear.get(hex);
  if (!v) {
    const c = new THREE.Color(hex);
    v = [c.r, c.g, c.b];
    linear.set(hex, v);
  }
  return v;
}

/** 三角形をためて 1 つの形にする。extra = 素材ごとの追加の属性 */
class Buf {
  pos = new Store(3);
  nor = new Store(3);
  col = new Store(3);
  uv = new Store(2);
  ex: Store | null;
  constructor(readonly exName?: string, exSize = 0) {
    this.ex = exName ? new Store(exSize) : null;
  }
  get tris() {
    return this.pos.n / 9;
  }
  /** 平らな多角形（外から見て反時計回り） */
  poly(p: P3[], c: P3, uv: [number, number][] | null, ex?: number[], n?: P3) {
    if (p.length < 3) return;
    const nn = n ?? normalOf(p[0], p[1], p[2]);
    for (let i = 1; i + 1 < p.length; i++)
      for (let q = 0; q < 3; q++) {
        const k = q === 0 ? 0 : i + q - 1;
        this.pos.push3(p[k][0], p[k][1], p[k][2]);
        this.nor.push3(nn[0], nn[1], nn[2]);
        this.col.push3(c[0], c[1], c[2]);
        if (uv) this.uv.push2(uv[k][0], uv[k][1]);
        else this.uv.push2(0, 0);
        if (this.ex && ex) {
          if (ex.length === 3) this.ex.push3(ex[0], ex[1], ex[2]);
          else this.ex.push2(ex[0], ex[1]);
        }
      }
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.pos.attr());
    g.setAttribute('normal', this.nor.attr());
    g.setAttribute('color', this.col.attr());
    g.setAttribute('aUv', this.uv.attr());
    if (this.ex && this.exName) g.setAttribute(this.exName, this.ex.attr());
    g.computeBoundingSphere();
    return g;
  }
}

function normalOf(a: P3, b: P3, c: P3): P3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const x = uy * vz - uz * vy;
  const y = uz * vx - ux * vz;
  const z = ux * vy - uy * vx;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** 東・北・高さ → ワールド */
const W = (p: EN, y: number): P3 => [p.e, y, -p.n];

/** 直方体（底面は描かない。onWall なら壁側の面も）。u の向きに lx、その左に lz */
export function emitBox(buf: Buf, b: Pick<Box, 'c' | 'y' | 'u' | 'lx' | 'ly' | 'lz' | 'color'>, bottom = false, onWall = false) {
  const { c, u } = b;
  const v = { e: -u.n, n: u.e };
  const at = (s: number, t: number): EN => ({ e: c.e + (u.e * s * b.lx + v.e * t * b.lz) / 2, n: c.n + (u.n * s * b.lx + v.n * t * b.lz) / 2 });
  const q = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
  const y0 = b.y;
  const y1 = b.y + b.ly;
  const col = lin(b.color);
  for (let i = 0; i < 4; i++) {
    // 壁に付く部品の、壁側の面は見えない
    if (onWall && i === 2) continue;
    const a = q[i];
    const d = q[(i + 1) % 4];
    const L = i % 2 ? b.lz : b.lx;
    const o = i % 2 ? 0.17 : 0;
    // 塀などの目地が続くように、横は位置から（u の向きの座標）
    const s0 = a.e * u.e + a.n * u.n + o;
    buf.poly([W(a, y0), W(d, y0), W(d, y1), W(a, y1)], col, [[s0, 0], [s0 + L, 0], [s0 + L, b.ly], [s0, b.ly]]);
  }
  buf.poly(q.map((p) => W(p, y1)), col, [[0, 0], [b.lx, 0], [b.lx, b.lz], [0, b.lz]]);
  if (bottom) buf.poly([...q].reverse().map((p) => W(p, y0)), col, [[0, 0], [b.lx, 0], [b.lx, b.lz], [0, b.lz]]);
}

/** 2 点を結ぶ角材（棟・隅棟・樋） */
function beam(buf: Buf, a: P3, b: P3, w: number, h: number, color: P3) {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const L = d.length();
  if (L < 0.05) return;
  d.divideScalar(L);
  const side = new THREE.Vector3(-d.z, 0, d.x).normalize().multiplyScalar(w / 2);
  const up = new THREE.Vector3().crossVectors(side, d).normalize();
  if (up.y < 0) up.negate();
  up.multiplyScalar(h);
  const p = (o: P3, s: number, t: number): P3 => [o[0] + side.x * s + up.x * t, o[1] + side.y * s + up.y * t, o[2] + side.z * s + up.z * t];
  const quad = (q: P3[], out: THREE.Vector3) => {
    const n = normalOf(q[0], q[1], q[2]);
    buf.poly(n[0] * out.x + n[1] * out.y + n[2] * out.z < 0 ? [...q].reverse() : q, color, null);
  };
  quad([p(a, -1, 1), p(b, -1, 1), p(b, 1, 1), p(a, 1, 1)], up);
  quad([p(a, 1, 0), p(b, 1, 0), p(b, 1, 1), p(a, 1, 1)], side);
  quad([p(a, -1, 0), p(b, -1, 0), p(b, -1, 1), p(a, -1, 1)], side.clone().negate());
  quad([p(a, -1, 0), p(a, 1, 0), p(a, 1, 1), p(a, -1, 1)], d.clone().negate());
  quad([p(b, -1, 0), p(b, 1, 0), p(b, 1, 1), p(b, -1, 1)], d);
}

interface Bufs {
  wall: Buf;
  roof: Buf;
  paint: Buf;
  glass: Buf;
  /** 壁に付く薄い部品（窓枠・幕板・樋など。影は落とさない） */
  trim: Buf;
  block: Buf;
}

/** 屋根 1 面ぶん: 上の面・下の面・軒先の小口 */
function roofPlane(bufs: Bufs, pts: P3[], outer: boolean[], h: HouseLook, col: P3, edge: P3, along: THREE.Vector3) {
  const T = 0.14;
  const n = normalOf(pts[0], pts[1], pts[2]);
  const P = n[1] < 0 ? [...pts].reverse() : pts;
  const out = n[1] < 0 ? outer.map((_, i) => outer[(pts.length * 2 - 2 - i) % pts.length]) : outer;
  const N = normalOf(P[0], P[1], P[2]);
  const nv = new THREE.Vector3(...N);
  const up = new THREE.Vector3().crossVectors(along, nv).normalize();
  if (up.y < 0) up.negate();
  const uv = P.map((p): [number, number] => [p[0] * along.x + p[1] * along.y + p[2] * along.z, p[0] * up.x + p[1] * up.y + p[2] * up.z]);
  const top = P.map((p): P3 => [p[0], p[1] + 0.05, p[2]]);
  bufs.roof.poly(top, col, uv, [h.roofStyle, (h.seed % 997) / 997], N);
  const low = P.map((p): P3 => [p[0], p[1] + 0.05 - T, p[2]]);
  bufs.paint.poly([...low].reverse(), edge, null);
  for (let i = 0; i < P.length; i++) {
    if (!out[i]) continue;
    const j = (i + 1) % P.length;
    bufs.paint.poly([low[i], low[j], top[j], top[i]], edge, null);
  }
}

function emitRoof(bufs: Bufs, h: HouseLook, r: RoofPiece) {
  const a = r.rect.long / 2;
  const b = r.rect.short / 2;
  const o = r.over;
  const col = lin(h.roofColor);
  const oldish = h.roofStyle === 0;
  const edge = lin(oldish ? '#8f8272' : h.seed % 3 ? '#e2dfd7' : '#5b5a58');
  const cap = lin(shade(h.roofColor, oldish ? 0.78 : 0.86));
  const gutter = lin(oldish ? '#7a6a58' : h.seed % 3 ? '#dcd9d1' : '#4f4e4d');
  const wall = lin(h.wall);
  const X = (s: number, t: number, y: number): P3 => W(rectPoint(r.rect, s, t), y);
  const u3 = new THREE.Vector3(r.rect.u.e, 0, -r.rect.u.n);
  const v3 = new THREE.Vector3(-r.rect.u.n, 0, -r.rect.u.e);
  const E = r.eaveY;
  const R = r.ridgeY;
  const capW = oldish ? 0.24 : 0.13;
  const capH = oldish ? 0.16 : 0.05;
  const lift = (p: P3): P3 => [p[0], p[1] + 0.04, p[2]];
  const gut = (p: P3, q: P3) => beam(bufs.paint, [p[0], p[1] - 0.1, p[2]], [q[0], q[1] - 0.1, q[2]], 0.11, 0.1, gutter);
  const wallTri = (p: P3[], base: number) => {
    const nn = normalOf(p[0], p[1], p[2]);
    const tx = -nn[2];
    const tz = nn[0];
    bufs.wall.poly(p, wall, p.map((q) => [q[0] * -tx + q[2] * -tz, q[1] - base] as [number, number]), [h.wallStyle, (h.seed % 997) / 997, R - base + 0.4]);
  };
  const outward = (p: P3[]) => {
    // 長方形の中心から外を向くように並べる
    const n = normalOf(p[0], p[1], p[2]);
    const c = W(r.rect.c, 0);
    return (p[0][0] - c[0]) * n[0] + (p[0][2] - c[2]) * n[2] < 0 ? [...p].reverse() : p;
  };
  if (r.kind === 'hip') {
    const k = (R - E) / b;
    const y0 = E - k * o;
    const m = Math.max(0, a - b);
    const A = X(-a - o, -b - o, y0);
    const B = X(a + o, -b - o, y0);
    const C = X(a + o, b + o, y0);
    const D = X(-a - o, b + o, y0);
    const R0 = X(-m, 0, R);
    const R1 = X(m, 0, R);
    const ridge = m > 0.05;
    roofPlane(bufs, ridge ? [A, B, R1, R0] : [A, B, R1], ridge ? [true, false, false, false] : [true, false, false], h, col, edge, u3);
    roofPlane(bufs, ridge ? [C, D, R0, R1] : [C, D, R1], ridge ? [true, false, false, false] : [true, false, false], h, col, edge, u3);
    roofPlane(bufs, [B, C, R1], [true, false, false], h, col, edge, v3);
    roofPlane(bufs, [D, A, R0], [true, false, false], h, col, edge, v3);
    for (const [p, q] of [[A, R0], [D, R0], [B, R1], [C, R1], ...(ridge ? [[R0, R1]] : [])] as [P3, P3][]) beam(bufs.paint, lift(p), lift(q), capW, capH, cap);
    gut(A, B);
    gut(B, C);
    gut(C, D);
    gut(D, A);
    return;
  }
  if (r.kind === 'gable') {
    const V = 0.3;
    const [al, cr] = r.ridgeLong ? [a, b] : [b, a];
    const Y = (s: number, t: number, y: number): P3 => (r.ridgeLong ? X(s, t, y) : X(t, -s, y));
    const k = (R - E) / cr;
    const y0 = E - k * o;
    const dir = r.ridgeLong ? u3 : v3;
    for (const sg of [-1, 1]) {
      const p = [Y(-al - V, sg * (cr + o), y0), Y(al + V, sg * (cr + o), y0), Y(al + V, 0, R), Y(-al - V, 0, R)];
      roofPlane(bufs, p, [true, true, false, true], h, col, edge, dir);
      gut(p[0], p[1]);
      // 妻壁
      wallTri(outward([Y(sg * al, -cr, E - 0.02), Y(sg * al, cr, E - 0.02), Y(sg * al, 0, R - 0.02)]), h.baseY);
    }
    beam(bufs.paint, lift(Y(-al - V, 0, R)), lift(Y(al + V, 0, R)), capW, capH, cap);
    return;
  }
  // 片流れ: 高い側の壁と、両脇の三角の壁
  const sg = r.highPlus ? 1 : -1;
  const k = (R - E) / (2 * b);
  const lo = E - k * o;
  const hi = R + k * o * 0.6;
  const p = [X(-a - 0.25, -sg * (b + o), lo), X(a + 0.25, -sg * (b + o), lo), X(a + 0.25, sg * (b + o * 0.6), hi), X(-a - 0.25, sg * (b + o * 0.6), hi)];
  roofPlane(bufs, p, [true, true, true, true], h, col, edge, u3);
  gut(p[0], p[1]);
  wallTri(outward([X(-a, sg * b, E - 0.02), X(a, sg * b, E - 0.02), X(a, sg * b, R), X(-a, sg * b, R)]), h.baseY);
  for (const s of [-1, 1]) wallTri(outward([X(s * a, -sg * b, E - 0.02), X(s * a, sg * b, E - 0.02), X(s * a, sg * b, R)]), h.baseY);
}

function emitHouse(bufs: Bufs, h: HouseLook) {
  const seed = (h.seed % 997) / 997;
  const wall = lin(h.wall);
  const low = h.wallLow ? lin(h.wallLow) : wall;
  if (h.solid) {
    // 形が実データ: 三角形はそのまま、模様の座標だけ付ける
    const each = (src: Float32Array, f: (p: P3[]) => void) => {
      for (let i = 0; i + 8 < src.length; i += 9) f([[src[i], src[i + 1], src[i + 2]], [src[i + 3], src[i + 4], src[i + 5]], [src[i + 6], src[i + 7], src[i + 8]]]);
    };
    each(h.solid.wall, (p) => {
      const n = normalOf(p[0], p[1], p[2]);
      const l = Math.hypot(n[0], n[2]) || 1;
      bufs.wall.poly(p, wall, p.map((q) => [(q[0] * n[2] - q[2] * n[0]) / l, q[1] - h.baseY] as [number, number]), [h.wallStyle, seed, h.wallTopY - h.baseY + 0.9], n);
    });
    const rc = lin(h.roofColor);
    each(h.solid.roof, (p) => {
      let n = normalOf(p[0], p[1], p[2]);
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      const l = Math.hypot(n[0], n[2]);
      const flat = l < 0.06;
      const ax = flat ? 1 : n[2] / l;
      const az = flat ? 0 : -n[0] / l;
      const up = new THREE.Vector3().crossVectors(new THREE.Vector3(ax, 0, az), new THREE.Vector3(...n));
      bufs.roof.poly(p, rc, p.map((q) => [q[0] * ax + q[2] * az, q[0] * up.x + q[1] * up.y + q[2] * up.z] as [number, number]), [flat ? 3 : h.roofStyle, seed], n);
    });
  } else {
    const top = h.wallTopY;
    const H = top - h.baseY;
    let s = 0;
    const split = h.wallLow ? h.baseY + h.floorH : null;
    if (!h.open) h.ring.forEach((a, i) => {
      const b = h.ring[(i + 1) % h.ring.length];
      const L = Math.hypot(b.e - a.e, b.n - a.n);
      const quad = (y0: number, y1: number, c: P3) =>
        bufs.wall.poly([W(a, y0), W(b, y0), W(b, y1), W(a, y1)], c, [[s, y0 - h.baseY], [s + L, y0 - h.baseY], [s + L, y1 - h.baseY], [s, y1 - h.baseY]], [h.wallStyle, seed, H + (h.parapet ? 3 : 0)]);
      if (split && split < top - 1) {
        quad(h.bottomY, split, low);
        quad(split, top, wall);
      } else quad(h.bottomY, top, wall);
      s += L;
    });
    if (h.open) canopyRoof(bufs, h, seed);
    else if (h.roofs.length) for (const r of h.roofs) emitRoof(bufs, h, r);
    else flatRoof(bufs, h, seed);
    for (const p of h.pents) emitPent(bufs, h, p);
    if (h.solar) emitSolar(bufs, h);
  }
  for (const b of h.boxes) {
    const thin = /window|door|downpipe|band/.test(b.part);
    emitBox(b.part === 'porch' ? bufs.block : thin ? bufs.trim : bufs.paint, b, h.floors < 12 && (b.part === 'balcony' || b.part === 'canopy') || b.part === 'hood', thin || b.part === 'shutter');
  }
  for (const p of h.panes) {
    const half = p.w / 2;
    const a = { e: p.c.e - p.u.e * half, n: p.c.n - p.u.n * half };
    const b = { e: p.c.e + p.u.e * half, n: p.c.n + p.u.n * half };
    const k = p.tone;
    const c: P3 = [0.028 + k * 0.42, 0.034 + k * 0.42, 0.04 + k * 0.4];
    bufs.glass.poly([W(a, p.y), W(b, p.y), W(b, p.y + p.h), W(a, p.y + p.h)], c, [[0, 0], [p.w, 0], [p.w, p.h], [0, p.h]]);
  }
}

/** 壁の無い屋根: 薄い板 */
function canopyRoof(bufs: Bufs, h: HouseLook, seed: number) {
  const y = h.wallTopY;
  const tri = THREE.ShapeUtils.triangulateShape(h.ring.map((p) => new THREE.Vector2(p.e, p.n)), []);
  const rc = lin(h.roofColor);
  const under = lin(shade(h.roofColor, 0.8));
  for (const t of tri) {
    const p = t.map((k) => h.ring[k]);
    bufs.roof.poly(p.map((q) => W(q, y)), rc, p.map((q) => [q.e, q.n] as [number, number]), [2, seed], [0, 1, 0]);
    bufs.paint.poly([...p].reverse().map((q) => W(q, y - 0.12)), under, null, undefined, [0, -1, 0]);
  }
  const edge = lin('#b9bbb9');
  h.ring.forEach((a, i) => {
    const b = h.ring[(i + 1) % h.ring.length];
    bufs.paint.poly([W(a, y - 0.12), W(b, y - 0.12), W(b, y), W(a, y)], edge, null);
  });
}

/** 下屋: 壁から下がる 1 面の屋根と、両脇の小さな三角 */
function emitPent(bufs: Bufs, h: HouseLook, p: Pent) {
  const o = { e: p.u.n, n: -p.u.e };
  const at = (s: number, d: number, y: number): P3 => W({ e: p.a.e + p.u.e * s + o.e * d, n: p.a.n + p.u.n * s + o.n * d }, y);
  const q = [at(-0.12, p.out, p.y - p.drop), at(p.L + 0.12, p.out, p.y - p.drop), at(p.L + 0.12, 0, p.y), at(-0.12, 0, p.y)];
  const edge = lin(h.roofStyle === 0 ? '#8f8272' : '#5b5a58');
  roofPlane(bufs, q, [true, true, false, true], h, lin(h.roofColor), edge, new THREE.Vector3(p.u.e, 0, -p.u.n));
  beam(bufs.paint, [q[0][0], q[0][1] - 0.1, q[0][2]], [q[1][0], q[1][1] - 0.1, q[1][2]], 0.1, 0.09, lin(h.roofStyle === 0 ? '#7a6a58' : '#4f4e4d'));
}

/** 太陽光パネル: 主な屋根の面に沿わせた、約 1 × 1.6 m の板の並び（場所と大きさは写真から） */
function emitSolar(bufs: Bufs, h: HouseLook) {
  const r = h.roofs.reduce((p, q) => (q.rect.long * q.rect.short > p.rect.long * p.rect.short ? q : p));
  const s = h.solar!;
  const b = r.rect.short / 2;
  const k = (r.ridgeY - r.eaveY) / b;
  const y = (t: number) => r.eaveY + k * (b - Math.abs(t)) + 0.15;
  const nu = Math.max(1, Math.round((s.s1 - s.s0) / 1.6));
  const nv = Math.max(1, Math.round((s.t1 - s.t0) / 0.98));
  const c: P3 = [0.012, 0.017, 0.032];
  const frame = lin('#9aa0a6');
  const quad = (s0: number, s1: number, t0: number, t1: number, up: number): P3[] => {
    const q: P3[] = [[s0, t0], [s1, t0], [s1, t1], [s0, t1]].map(([a, t]) => W(rectPoint(r.rect, a, t), y(t) + up));
    return normalOf(q[0], q[1], q[2])[1] < 0 ? q.reverse() : q;
  };
  bufs.paint.poly(quad(s.s0 - 0.03, s.s1 + 0.03, s.t0 - 0.03, s.t1 + 0.03, 0), frame, null);
  const du = (s.s1 - s.s0) / nu;
  const dv = (s.t1 - s.t0) / nv;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) bufs.glass.poly(quad(s.s0 + i * du + 0.02, s.s0 + (i + 1) * du - 0.02, s.t0 + j * dv + 0.02, s.t0 + (j + 1) * dv - 0.02, 0.02), c, null);
}

/** 陸屋根: 屋上の面と、まわりの立ち上がり（影の計算の高さを越えないよう、内側を下げる） */
function flatRoof(bufs: Bufs, h: HouseLook, seed: number) {
  const top = h.wallTopY;
  const y = top - h.parapet;
  const ring = h.ring;
  const tri = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p.e, p.n)), []);
  const rc = lin(h.roofColor);
  for (const t of tri) {
    const p = t.map((k) => ring[k]);
    bufs.roof.poly(p.map((q) => W(q, y)), rc, p.map((q) => [q.e, q.n] as [number, number]), [3, seed], [0, 1, 0]);
  }
  if (h.parapet < 0.05) return;
  const cap = shade(h.wall, 1.04);
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b.e - a.e, b.n - a.n);
    if (L < 0.3) return;
    const u = { e: (b.e - a.e) / L, n: (b.n - a.n) / L };
    const c = { e: (a.e + b.e) / 2 - u.n * 0.1, n: (a.n + b.n) / 2 + u.e * 0.1 };
    emitBox(bufs.paint, { c, y: y - 0.02, u, lx: L, ly: h.parapet + 0.03, lz: 0.24, color: cap });
  });
}

const KIND_SEED = (p: EN) => (hashSeed(`${p.e.toFixed(1)},${p.n.toFixed(1)}`) % 997) / 997;

/** 敷物 1 枚: 平らな段の上なら 1 枚、地面の上なら 1.6 m ごとに分けて沿わせる */
function emitPatch(buf: Buf, p: Patch, groundY: (e: number, n: number) => number) {
  const [a, b, c, d] = p.pts;
  const lift = 0.012 + p.z * 0.005;
  const col = lin(p.color);
  const ex = [p.kind, KIND_SEED(a), 0];
  const Lu = Math.hypot(b.e - a.e, b.n - a.n);
  const Lv = Math.hypot(d.e - a.e, d.n - a.n);
  const u = { e: (b.e - a.e) / (Lu || 1), n: (b.n - a.n) / (Lu || 1) };
  let nu = 1;
  let nv = 1;
  if (p.y == null) {
    // 平らなら 1 枚。地面がうねる所だけ細かく分ける（めり込んで縁がぎざぎざに見えないように）
    const ga = groundY(a.e, a.n);
    const gb = groundY(b.e, b.n);
    const gc = groundY(c.e, c.n);
    const gd = groundY(d.e, d.n);
    let off = 0;
    for (const s of [0, 0.25, 0.5, 0.75, 1]) for (const t of [0, 0.25, 0.5, 0.75, 1]) off = Math.max(off, Math.abs(groundY((a.e * (1 - s) + b.e * s) * (1 - t) + (d.e * (1 - s) + c.e * s) * t, (a.n * (1 - s) + b.n * s) * (1 - t) + (d.n * (1 - s) + c.n * s) * t) - ((ga * (1 - s) + gb * s) * (1 - t) + (gd * (1 - s) + gc * s) * t)));
    if (off > 0.008) {
      const st = off > 0.05 ? 0.8 : 1.6;
      nu = Math.max(1, Math.ceil(Lu / st));
      nv = Math.max(1, Math.ceil(Lv / st));
    }
  }
  const at = (i: number, j: number): EN => {
    const s = i / nu;
    const t = j / nv;
    return { e: (a.e * (1 - s) + b.e * s) * (1 - t) + (d.e * (1 - s) + c.e * s) * t, n: (a.n * (1 - s) + b.n * s) * (1 - t) + (d.n * (1 - s) + c.n * s) * t };
  };
  const uv = (q: EN): [number, number] => [q.e * u.e + q.n * u.n, -q.e * u.n + q.n * u.e];
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      buf.poly(q.map((v) => W(v, (p.y ?? groundY(v.e, v.n)) + lift)), col, q.map(uv), ex);
    }
}

/** 地面に沿った低い山形の帯（うね・切り株の列・あぜ） */
function emitRidge(buf: Buf, r: Ridge, kind: number, groundY: (e: number, n: number) => number) {
  const L = Math.hypot(r.b.e - r.a.e, r.b.n - r.a.n);
  if (L < 0.5) return;
  const u = { e: (r.b.e - r.a.e) / L, n: (r.b.n - r.a.n) / L };
  const col = lin(r.color);
  const n = Math.max(1, Math.round(L / 7));
  const ex = [kind, KIND_SEED(r.a), 0];
  const at = (s: number, t: number, h: number): P3 => {
    const k = (s <= 0 && r.taper?.[0]) || (s >= L - 1e-6 && r.taper?.[1]) ? 0.12 : 1;
    const p = { e: r.a.e + u.e * s - u.n * t * k, n: r.a.n + u.n * s + u.e * t * k };
    return W(p, groundY(p.e, p.n) + (h > 0 ? h * k : h));
  };
  for (let i = 0; i < n; i++) {
    const s0 = (L * i) / n;
    const s1 = (L * (i + 1)) / n;
    for (const sg of [-1, 1]) {
      const q = [at(s0, (sg * r.w) / 2, -0.02), at(s1, (sg * r.w) / 2, -0.02), at(s1, 0, r.h), at(s0, 0, r.h)];
      const uv: [number, number][] = [[s0, 0], [s1, 0], [s1, r.w / 2], [s0, r.w / 2]];
      if (sg > 0) {
        q.reverse();
        uv.reverse();
      }
      buf.poly(q, col, uv, ex);
    }
  }
}

/** 葉のかたまり 1 つ（単位の樹冠: 半径 1・中心 (0, 0, 0)）。カードを球の面に並べ、法線は球の外向き */
function crownGeometry(cards: number, seed: number, squash: number, conical: boolean): THREE.BufferGeometry {
  const r = rng(seed);
  const buf = { p: [] as number[], n: [] as number[], uv: [] as number[], c: [] as number[] };
  for (let i = 0; i < cards; i++) {
    // 黄金角で均等に
    const y = 1 - ((i + 0.5) / cards) * 1.92;
    const a = i * 2.39996 + r() * 0.5;
    const taper = conical ? clamp(1.05 - (y + 0.92) * 0.45, 0.2, 1) : 1;
    const rad = Math.sqrt(Math.max(0, 1 - y * y));
    const d = 0.62 + r() * 0.24;
    const lump = 0.86 + 0.24 * Math.sin(a * 2 + seed) * Math.cos(y * 3 + seed);
    const c = new THREE.Vector3(Math.cos(a) * rad * d * lump * taper, y * d * squash, Math.sin(a) * rad * d * lump * taper);
    const nn = new THREE.Vector3(Math.cos(a) * rad, y * 0.9 + 0.25, Math.sin(a) * rad).normalize();
    const size = (conical ? 0.4 : 0.52) * (0.75 + r() * 0.5);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * 6.28, r() * 6.28, r() * 6.28));
    // カードを外向きに近づける（ばらつき 5 割）
    q.slerp(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nn), 0.5);
    const ux = new THREE.Vector3(1, 0, 0).applyQuaternion(q).multiplyScalar(size);
    const uy = new THREE.Vector3(0, 1, 0).applyQuaternion(q).multiplyScalar(size);
    // 内側・下ほど暗い
    const k = clamp(0.5 + 0.32 * (y + 0.3) + (r() - 0.5) * 0.26 + 0.16 * d, 0.3, 1.08);
    const v = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([s, t]) => c.clone().addScaledVector(ux, s).addScaledVector(uy, t));
    for (const j of [0, 1, 2, 0, 2, 3]) {
      buf.p.push(v[j].x, v[j].y, v[j].z);
      const m = v[j].clone().normalize().lerp(nn, 0.5).normalize();
      buf.n.push(m.x, m.y, m.z);
      buf.uv.push(j === 0 || j === 3 ? 0 : 1, j < 2 ? 0 : 1);
      buf.c.push(k, k, k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(buf.n, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.c, 3));
  g.computeBoundingSphere();
  return g;
}

/** 葉のカードを、外向きに並べる（小さめのカード。中と下は暗い） */
function cardCluster(list: { c: THREE.Vector3; n: THREE.Vector3; size: number; k: number }[], seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const p: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  for (const o of list) {
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), o.n);
    q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((r() - 0.5) * 1.1, (r() - 0.5) * 1.1, r() * 6.28)));
    const ux = new THREE.Vector3(1, 0, 0).applyQuaternion(q).multiplyScalar(o.size);
    const uy = new THREE.Vector3(0, 1, 0).applyQuaternion(q).multiplyScalar(o.size);
    const v = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => o.c.clone().addScaledVector(ux, s).addScaledVector(uy, t));
    for (const j of [0, 1, 2, 0, 2, 3]) {
      p.push(v[j].x, v[j].y, v[j].z);
      nor.push(o.n.x, o.n.y, o.n.z);
      uv.push(j === 0 || j === 3 ? 0 : 1, j < 2 ? 0 : 1);
      const k = o.k * (0.92 + r() * 0.12);
      col.push(k, k, k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

/** 低木 1 株（半径 1 の、底の平らなこんもりした形。中心は底から 0.5） */
function shrubGeometry(cards: number): THREE.BufferGeometry {
  const r = rng(23);
  return cardCluster(
    Array.from({ length: cards }, (_, i) => {
      const y = 1 - ((i + 0.5) / cards) * 1.3;
      const a = i * 2.39996 + r() * 0.6;
      const s = Math.sqrt(Math.max(0.05, 1 - Math.max(0, y) * Math.max(0, y)));
      const d = 0.6 + r() * 0.22;
      const n = new THREE.Vector3(Math.cos(a) * s, Math.max(0.12, y) + 0.2, Math.sin(a) * s).normalize();
      return { c: new THREE.Vector3(Math.cos(a) * s * d, y * d, Math.sin(a) * s * d), n, size: 0.36 + r() * 0.16, k: clamp(0.62 + y * 0.34, 0.4, 1) };
    }),
    29,
  );
}

/** 生垣 1 区切り（1 × 1 × 1 の箱の、上・両側に葉のカード。底が 0） */
function hedgeGeometry(cards: number): THREE.BufferGeometry {
  const r = rng(31);
  return cardCluster(
    Array.from({ length: cards }, (_, i) => {
      const f = i % 5;
      const x = ((((i * 0.618) % 1) + r() * 0.1) % 1) - 0.5;
      const n = f === 0 ? new THREE.Vector3(0, 1, 0.05) : new THREE.Vector3((r() - 0.5) * 0.3, 0.25, f < 3 ? 1 : -1);
      const y = f === 0 ? 0.96 : 0.08 + ((i * 0.37) % 1) * 0.86;
      const z = f === 0 ? r() - 0.5 : (f < 3 ? 1 : -1) * (0.42 + r() * 0.08);
      return { c: new THREE.Vector3(x, y, z * (f === 0 ? 0.7 : 1)), n: n.normalize(), size: 0.2 + r() * 0.08, k: clamp(0.5 + y * 0.5, 0.45, 1) };
    }),
    37,
  );
}

/** 電柱 1 本（地面から上。高さ 1 m あたりの縮尺は使わず、そのままの寸法で h = 10 m） */
function poleGeometry(transformer: boolean): THREE.BufferGeometry {
  const b = new Buf();
  const N = 8;
  const con = lin('#a9a79f');
  const steel = lin('#9a9d9d');
  const cyl = (x: number, z: number, y0: number, y1: number, r0: number, r1: number, col: P3, cap = false) => {
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2;
      const a1 = ((i + 1) / N) * Math.PI * 2;
      const p = (a: number, r: number, y: number): P3 => [x + Math.cos(a) * r, y, z - Math.sin(a) * r];
      const q = [p(a0, r0, y0), p(a1, r0, y0), p(a1, r1, y1), p(a0, r1, y1)];
      // 丸く見えるよう、法線は半径の向き
      const st = b.pos.n;
      b.poly(q, col, null);
      const cnt = (b.pos.n - st) / 3;
      for (let k = 0; k < cnt; k++) {
        const at = b.nor.n - (cnt - k) * 3;
        const px = b.pos.a[st + k * 3] - x;
        const pz = b.pos.a[st + k * 3 + 2] - z;
        const l = Math.hypot(px, pz) || 1;
        b.nor.a[at] = px / l;
        b.nor.a[at + 1] = 0;
        b.nor.a[at + 2] = pz / l;
      }
      if (cap) b.poly([[x, y1, z], p(a0, r1, y1), p(a1, r1, y1)], col, null, undefined, [0, 1, 0]);
    }
  };
  cyl(0, 0, 0, 10, 0.17, 0.1, con, true);
  // 黄と黒の足元の標識板は付けない。腕金（道の側 = +x）
  const box = (x: number, y: number, z: number, lx: number, ly: number, lz: number, c: P3) => {
    const t = new Buf();
    emitBox(t, { c: { e: x, n: -z }, y, u: { e: 1, n: 0 }, lx, ly, lz, color: '#ffffff' }, true);
    for (let i = 0; i < t.pos.n; i += 3) {
      b.pos.push3(t.pos.a[i], t.pos.a[i + 1], t.pos.a[i + 2]);
      b.nor.push3(t.nor.a[i], t.nor.a[i + 1], t.nor.a[i + 2]);
      b.col.push3(c[0], c[1], c[2]);
    }
    for (let i = 0; i < t.uv.n; i += 2) b.uv.push2(0, 0);
  };
  const ins = lin('#e6e4de');
  box(0.1, 9.55, 0.13, 1.7, 0.08, 0.08, steel);
  for (const x of [-0.55, 0.15, 0.75]) cyl(x, 0.13, 9.62, 9.78, 0.05, 0.035, ins, true);
  box(0.12, 8.1, 0.12, 0.5, 0.06, 0.06, steel);
  for (const y of [8.0, 8.25]) cyl(0.2, 0.12, y, y + 0.1, 0.04, 0.04, ins, true);
  box(0.14, 6.1, 0, 0.18, 0.36, 0.14, lin('#6d7072'));
  for (let i = 0; i < 9; i++) box(i % 2 ? 0.17 : -0.17, 2.2 + i * 0.45, 0, 0.16, 0.02, 0.02, steel);
  if (transformer) {
    box(0, 7.55, 0.05, 0.9, 0.07, 0.6, steel);
    for (const x of [-0.38, 0.4]) cyl(x, 0.12, 7.62, 8.42, 0.25, 0.25, lin('#b9bcbb'), true);
  }
  return b.geometry();
}

export interface TownScene {
  group: THREE.Group;
  guard: SiteGuard;
  /** 地形に付ける材料 */
  ground: THREE.MeshStandardMaterial | null;
  farColor: THREE.Color;
  textures: THREE.Texture[];
  /** 推測の物の影を届かせない範囲を決める（敷地と計画の家を囲む直方体） */
  setGuard(pts: EN[], topY: number, groundY: (e: number, n: number) => number): void;
  dispose(): void;
  stats: { meshes: number; triangles: number };
}

/** 地面の材料に渡すテクスチャを作る */
export function groundTextures(...a: Parameters<typeof textureSteps>): GroundTextures {
  return drain(textureSteps(...a));
}

function* textureSteps(plan: TownPlan, input: TownInput, photo: Photo): Generator<void, GroundTextures> {
  const f = plan.field;
  const half = input.radius;
  const n = f?.n ?? 640;
  const cell = f?.cell ?? (half * 2) / n;
  // 距離は半精度の小数で渡す（8 ビットだと 5 cm 刻みになり、白線・縁石が波打つ）
  const half16 = THREE.DataUtils.toHalfFloat;
  const data = new Uint16Array(n * n * 4);
  const far6 = half16(FIELD_SPAN);
  const none = half16(-FIELD_SPAN);
  for (let k = 0; k < n * n; k++) {
    if (k % 200000 === 199999) yield;
    data[k * 4] = f ? half16(f.dist[k]) : none;
    data[k * 4 + 1] = f && f.walk[k] ? half16(f.walk[k]) : 0;
    data[k * 4 + 2] = far6;
    data[k * 4 + 3] = f && f.lines[k] ? half16(f.lines[k]) : 0;
  }
  if (input.site && input.site.length >= 3) {
    const es = input.site.map((p) => p.e);
    const ns = input.site.map((p) => p.n);
    const px = (v: number) => clamp(Math.floor((v + half) / cell), 0, n - 1);
    for (let j = px(Math.min(...ns) - 7); j <= px(Math.max(...ns) + 7); j++)
      for (let i = px(Math.min(...es) - 7); i <= px(Math.max(...es) + 7); i++) data[(j * n + i) * 4 + 2] = half16(ringSigned({ e: (i + 0.5) * cell - half, n: (j + 0.5) * cell - half }, input.site));
  }
  const tex = (d: Uint8Array | Uint8ClampedArray, w: number, h: number, srgb = false, fmt: THREE.PixelFormat = THREE.RGBAFormat) => {
    const t = new THREE.DataTexture(new Uint8Array(d.buffer as ArrayBuffer), w, h, fmt, THREE.UnsignedByteType);
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  const field = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  field.magFilter = THREE.LinearFilter;
  field.needsUpdate = true;
  // 白線・縁石がぼけないよう、距離の図は縮小版を使わない
  field.minFilter = THREE.LinearFilter;
  field.generateMipmaps = false;
  // 地面の色: 写真から読んだ種類の地図（土・砂利・草・舗装）。写真そのものは貼らない
  yield;
  const gm = plan.ground?.map ?? groundMap(photo, plan.photo ?? readPhoto(photo, []), [], [], half, () => true);
  const ground = tex(gm.rgba, gm.n, gm.n, true);
  yield;
  // 建物の足元のかげり: 0.5 m のます目に建物を塗り、2 回ぼかす
  const m = Math.round((half * 2) / 0.5);
  let c = new Float32Array(m * m);
  for (const h of plan.houses) {
    const es = h.ring.map((p) => p.e);
    const ns = h.ring.map((p) => p.n);
    const q = (v: number) => clamp(Math.floor((v + half) * 2), 0, m - 1);
    for (let j = q(Math.min(...ns)); j <= q(Math.max(...ns)); j++)
      for (let i = q(Math.min(...es)); i <= q(Math.max(...es)); i++) if (inRing({ e: (i + 0.5) / 2 - half, n: (j + 0.5) / 2 - half }, h.ring)) c[j * m + i] = 1;
  }
  for (let pass = 0; pass < 2; pass++)
    for (const st of [1, m]) {
      yield;
      const o = new Float32Array(m * m);
      for (let k = st * 2; k < m * m - st * 2; k++) o[k] = (c[k - 2 * st] + c[k - st] + c[k] + c[k + st] + c[k + 2 * st]) / 5;
      c = o;
    }
  const contact = tex(Uint8Array.from(c, (v) => Math.round(v * 255)), m, m, false, THREE.RedFormat);
  return { field, ground, contact, half, photo: { west: -gm.half, east: gm.half, south: -gm.half, north: gm.half } };
}

/** 割り付けから描画の一式を作る */
export function drawTown(plan: TownPlan, input: TownInput): TownScene {
  return drain(drawSteps(plan, input));
}

/** 描画の一式を段に分けて作る（画面では yield の所で操作と描画を通す） */
export function* drawSteps(plan: TownPlan, input: TownInput): Generator<void, TownScene> {
  const group = new THREE.Group();
  group.name = 'assumed-town';
  const guard = siteGuard();
  const depth = guardedDepthMaterial(guard);
  let triangles = 0;
  const add = (g: THREE.BufferGeometry, m: THREE.Material, name: string, cast: boolean, count = 0): THREE.Mesh => {
    const mesh = count ? new THREE.InstancedMesh(g, m, count) : new THREE.Mesh(g, m);
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (cast) mesh.customDepthMaterial = depth;
    mesh.raycast = () => {};
    mesh.userData = { townAssumed: true, noShadow: true, overlay: true };
    triangles += (g.getAttribute('position').count / 3) * (count || 1);
    group.add(mesh);
    return mesh;
  };
  const bufs: Bufs = { wall: new Buf('aWall', 3), roof: new Buf('aRoof', 2), paint: new Buf(), glass: new Buf(), trim: new Buf(), block: new Buf() };
  for (const [k, h] of plan.houses.entries()) {
    if (!h.skip) emitHouse(bufs, h);
    if (k % 8 === 7) yield;
  }
  yield;
  for (const b of plan.street.boxes) emitBox(b.part === 'retain' || b.part === 'step' || (b.part === 'fence' && b.lz > 0.1 && b.ly > 0.2) ? bufs.block : bufs.paint, b, b.part === 'carport');
  // 壁・屋根は、もとの建物の形が影を落とす（実測の高さ）。推測の部品の影は落とすが、敷地と計画の家には届かせない
  yield;
  add(bufs.wall.geometry(), wallSkin(), 'town-walls', false);
  yield;
  add(bufs.roof.geometry(), roofMaterial(), 'town-roofs', true);
  yield;
  const paint = paintMaterial();
  add(bufs.paint.geometry(), paint, 'town-parts', true);
  if (bufs.trim.tris) add(bufs.trim.geometry(), paint, 'town-trim', false);
  if (bufs.glass.tris) add(bufs.glass.geometry(), glassMaterial(), 'town-glass', false);
  if (bufs.block.tris) add(bufs.block.geometry(), blockMaterial(), 'town-blocks', true);

  yield;
  // 庭の敷物・うね・あぜ: 地面に沿わせる
  const yard = new Buf('aKind', 3);
  for (const p of plan.street.patches) emitPatch(yard, p, input.groundY);
  for (const r of plan.rows) emitRidge(yard, r, 5, input.groundY);
  for (const r of plan.banks) emitRidge(yard, r, 6, input.groundY);
  if (yard.tris) add(yard.geometry(), yardSkin(), 'town-yard', false);

  yield;
  // 木・低木・生垣
  const M = new THREE.Matrix4();
  const Q = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);
  const TILT = new THREE.Quaternion();
  const place = (mesh: THREE.Mesh, list: { x: number; y: number; z: number; sx: number; sy: number; sz: number; ry: number; c?: P3; up?: EN }[]) => {
    const im = mesh as THREE.InstancedMesh;
    list.forEach((t, i) => {
      Q.setFromAxisAngle(UP, t.ry);
      if (t.up) Q.premultiply(TILT.setFromUnitVectors(UP, new THREE.Vector3(t.up.e, 1, -t.up.n).normalize()));
      im.setMatrixAt(i, M.compose(new THREE.Vector3(t.x, t.y, t.z), Q, new THREE.Vector3(t.sx, t.sy, t.sz)));
      if (t.c) im.setColorAt(i, new THREE.Color(t.c[0], t.c[1], t.c[2]));
    });
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
  };
  const canTex = typeof document !== 'undefined';
  const leafTex = canTex ? leafCardTexture('#8f9c86', '#b3bca4', 3, 0.11) : new THREE.Texture();
  const leaf = leafMaterial(leafTex, '#ffffff');
  const tint = (s: number): P3 => {
    const k = 0.86 + ((s >>> 5) % 100) / 260;
    const w = ((s >>> 11) % 100) / 100;
    return [k * (0.86 + 0.28 * w), k, k * (0.82 - 0.12 * w)];
  };
  const big = plan.trees.filter((t) => t.r >= 1.1 || t.stem);
  const crowns: Parameters<typeof place>[1][] = [[], []];
  const trunks: Parameters<typeof place>[1] = [];
  for (const t of big) {
    const ch = t.h * (t.stem ? 0.56 : 0.62);
    crowns[t.seed % 4 === 0 ? 1 : 0].push({ x: t.e, y: t.y + t.h - ch * 0.5, z: -t.n, sx: t.r * 1.12, sy: ch * 0.62, sz: t.r * 1.12, ry: (t.seed % 628) / 100, c: tint(t.seed) });
    trunks.push({ x: t.e, y: t.y - 0.1, z: -t.n, sx: 0.05 + t.r * 0.045, sy: t.h * 0.62, sz: 0.05 + t.r * 0.045, ry: 0 });
  }
  if (crowns[0].length) place(add(crownGeometry(input.light ? 34 : 64, 5, 1, false), leaf, 'town-trees', true, crowns[0].length), crowns[0]);
  if (crowns[1].length) place(add(crownGeometry(input.light ? 40 : 80, 11, 1.1, true), leaf, 'town-trees', true, crowns[1].length), crowns[1]);
  if (trunks.length) place(add(new THREE.CylinderGeometry(0.75, 1.1, 1, 6, 1, true).translate(0, 0.5, 0).toNonIndexed(), new THREE.MeshStandardMaterial({ color: '#6b5c4c', roughness: 0.95 }), 'town-trunks', true, trunks.length), trunks);
  const small: Parameters<typeof place>[1] = [];
  for (const t of plan.trees) if (t.r < 1.1 && !t.stem) small.push({ x: t.e, y: t.y + t.h * 0.24, z: -t.n, sx: t.r * 1.15, sy: t.h * 0.76, sz: t.r * 1.1, ry: (t.seed % 628) / 100, c: tint(t.seed) });
  // 低木: 大きさの違う 2〜3 のこんもりした株の寄せ植え。底は地面に平らに着く
  for (const s of plan.street.shrubs) {
    const sd = hashSeed(`${s.e.toFixed(1)},${s.n.toFixed(1)}`);
    const h = s.h ?? s.r * 1.5;
    const n = input.light ? 1 : 1 + (sd % 3);
    for (let i = 0; i < n; i++) {
      const a = ((sd >>> 4) % 628) / 100 + i * 2.2;
      const k = i ? 0.55 + ((sd >>> (i * 3)) % 10) / 40 : 1;
      const d = i ? s.r * 0.75 : 0;
      small.push({ x: s.e + Math.cos(a) * d, y: s.y + h * k * 0.24, z: -s.n + Math.sin(a) * d, sx: s.r * 1.1 * k, sy: h * k * 0.76, sz: s.r * 1.05 * k, ry: a, c: tint(sd + i * 977) });
    }
  }
  const boxy: Parameters<typeof place>[1] = [];
  for (const h of plan.street.hedges) {
    // 生垣: 四角く刈り込んだ帯
    const L = Math.hypot(h.b.e - h.a.e, h.b.n - h.a.n);
    const n = Math.max(1, Math.round(L / 0.9));
    const ry = Math.atan2(h.b.n - h.a.n, h.b.e - h.a.e);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const sd = hashSeed(`${(h.a.e + i).toFixed(1)},${h.a.n.toFixed(1)}`);
      boxy.push({ x: h.a.e + (h.b.e - h.a.e) * t, y: h.y0 + (h.y1 - h.y0) * t, z: -(h.a.n + (h.b.n - h.a.n) * t), sx: (L / n) * 1.04, sy: h.h * (0.97 + (sd % 10) / 160), sz: h.w, ry: ry + (sd % 2 ? Math.PI : 0), c: tint((sd & 0xffffe000) | 0x1f) });
    }
  }
  if (small.length) place(add(shrubGeometry(input.light ? 16 : 26), leaf, 'town-shrubs', true, small.length), small);
  if (boxy.length) place(add(hedgeGeometry(input.light ? 22 : 44), leaf, 'town-hedges', true, boxy.length), boxy);

  yield;
  // 電柱と電線
  for (const tr of [false, true]) {
    const list = plan.street.poles.filter((p) => p.transformer === tr);
    if (!list.length) continue;
    place(
      add(poleGeometry(tr), paint, 'town-poles', true, list.length),
      list.map((p) => ({ x: p.p.e, y: p.y + p.h - 10 < p.y ? p.y + p.h - 10 : p.y, z: -p.p.n, sx: 1, sy: p.h >= 10 ? p.h / 10 : 1, sz: 1, ry: Math.atan2(p.side.n, p.side.e) })),
    );
  }
  for (const thick of [false, true]) {
    const pos: number[] = [];
    const fade: number[] = [];
    const clear = (p: P3) => {
      // 計画の敷地のまわりは薄くする（計画の家の前を横切る線で、日当たりを見る邪魔をしない）
      const g = siteGap(input, { e: p[0], n: -p[2] });
      return 0.12 + 0.88 * clamp((g - 14) / 30, 0, 1);
    };
    for (const w of plan.street.wires) {
      if (w.thick !== thick) continue;
      const N = input.light ? 5 : 9;
      const at = (t: number): P3 => [w.a[0] + (w.b[0] - w.a[0]) * t, w.a[1] + (w.b[1] - w.a[1]) * t - w.sag * 4 * t * (1 - t), -(w.a[2] + (w.b[2] - w.a[2]) * t)];
      for (let i = 0; i < N; i++)
        for (const q of [at(i / N), at((i + 1) / N)]) {
          pos.push(...q);
          fade.push(clear(q));
        }
    }
    if (!pos.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aFade', new THREE.Float32BufferAttribute(fade, 1));
    const { material, height } = wireMaterial(thick);
    const l = new THREE.LineSegments(g, material);
    const size = new THREE.Vector2();
    l.onBeforeRender = (r) => {
      height.value = r.getCurrentViewport(new THREE.Vector4()).w || r.getDrawingBufferSize(size).y;
    };
    l.name = 'town-wires';
    l.raycast = () => {};
    l.userData = { townAssumed: true, noShadow: true, overlay: true };
    group.add(l);
  }

  // 車（自前の形。ナンバーの文字・ロゴ・人は無い）
  const lotCars = plan.ground?.cars ?? [];
  if (plan.street.cars.length + lotCars.length) {
    const mb = new MeshBuilder();
    buildPlanCar(mb, new THREE.Vector3(), new THREE.Vector3(1, 0, 0));
    const { body, rest } = carGeometries(mb);
    const tones: P3[] = [lin('#e9e9e6'), lin('#c9ccce'), lin('#2c2e31'), lin('#6f7377'), lin('#39424f'), lin('#e2dfd7'), lin('#8a6a66')];
    const list = plan.street.cars.map((c) => ({ x: c.c.e, y: c.y, z: -c.c.n, sx: 0.94, sy: 1.06, sz: 0.92, ry: Math.atan2(c.dir.n, c.dir.e), up: c.up, c: tones[c.tone % 6] }));
    // 駐車場の車: 写真に写っていた区画にだけ置く（赤は写真で赤かった所だけ）
    const slope = (q: EN): EN => ({ e: (input.groundY(q.e - 1, q.n) - input.groundY(q.e + 1, q.n)) / 2, n: (input.groundY(q.e, q.n - 1) - input.groundY(q.e, q.n + 1)) / 2 });
    for (const c of lotCars) list.push({ x: c.c.e, y: input.groundY(c.c.e, c.c.n) + 0.02, z: -c.c.n, sx: 0.94, sy: 1.06, sz: 0.92, ry: Math.atan2(c.dir.n, c.dir.e), up: slope(c.c), c: tones[c.tone === 5 ? 6 : c.tone] });
    const paint = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.28, metalness: 0.1 });
    place(add(body, paint, 'town-cars', true, list.length), list);
    const dark = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.3 });
    place(add(rest, dark, 'town-cars', false, list.length), list.map((t) => ({ ...t, c: undefined })));
  }

  // 道の中央線・停止線: 地形に沿わせる
  if (plan.street.marks.length) {
    const b = new Buf();
    const col = lin('#dcdcd6');
    for (const m of plan.street.marks) {
      const L = Math.hypot(m.b.e - m.a.e, m.b.n - m.a.n);
      const u = { e: (m.b.e - m.a.e) / L, n: (m.b.n - m.a.n) / L };
      const v = { e: (-u.n * m.w) / 2, n: (u.e * m.w) / 2 };
      const n = Math.max(1, Math.ceil(L / 1.5));
      for (let i = 0; i < n; i++) {
        const p = (t: number, s: number): P3 => {
          const q = { e: m.a.e + u.e * L * t + v.e * s, n: m.a.n + u.n * L * t + v.n * s };
          return W(q, input.groundY(q.e, q.n) + 0.015);
        };
        b.poly([p(i / n, -1), p((i + 1) / n, -1), p((i + 1) / n, 1), p(i / n, 1)], col, null);
      }
    }
    add(b.geometry(), new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12 }), 'town-marks', false);
  }

  yield;
  const farColor = new THREE.Color(0.25, 0.25, 0.24);
  const gm = plan.ground?.map;
  if (gm) {
    const c = [0, 0, 0];
    const n = gm.rgba.length / 4;
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += gm.rgba[i * 4 + k] / n / 255;
    farColor.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  }
  // 写真が取れなくても、道の線があれば無地の地面に道を描く
  const base = input.photo ?? (plan.field && plan.photo ? blankPhoto(input.radius) : null);
  const gt = base ? yield* textureSteps(plan, input, base) : null;
  const ground = gt ? groundMaterial(gt, farColor) : null;
  const setGuard = (pts: EN[], topY: number, groundY: (e: number, n: number) => number) => {
    const r = boundRect(pts);
    let y0 = Infinity;
    for (const p of pts) y0 = Math.min(y0, groundY(p.e, p.n));
    guard.uC.value.set(r.c.e, (y0 - 0.5 + topY) / 2, -r.c.n);
    guard.uE.value.set(r.long / 2 + 0.6, (topY - y0 + 0.5) / 2, r.short / 2 + 0.6);
    // 長手の向き（東 u.e・南 −u.n）
    guard.uR.value.set(r.u.e, -r.u.n);
  };
  return { group, guard, ground, farColor, textures: gt ? [gt.field, gt.ground, gt.contact] : [], setGuard, dispose: () => depth.dispose(), stats: { meshes: group.children.length, triangles: Math.round(triangles) } };
}

/** 車の形を、車体の色で塗る部分と、それ以外（色は頂点に）に分ける */
function carGeometries(mb: MeshBuilder): { body: THREE.BufferGeometry; rest: THREE.BufferGeometry } {
  const COLORS: Record<string, string> = { 'x.tire': '#17181a', 'x.carGlass': '#1f262b', 'x.steel': '#b5b8ba', 'x.carLamp': '#e8ecef', 'x.carTail': '#8f1d1c', 'l.gardenWallCap': '#d9d9d6' };
  const blank = new THREE.MeshBasicMaterial();
  const built = new Map((mb.build(() => blank).children as THREE.Mesh[]).map((m) => [m.name, m.geometry] as const));
  const take = (keys: string[], colored: boolean) => {
    const pos: number[] = [];
    const nor: number[] = [];
    const col: number[] = [];
    for (const k of keys) {
      const g = built.get(k);
      if (!g) continue;
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      const c = lin(COLORS[k] ?? '#33363a');
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i));
        nor.push(n.getX(i), n.getY(i), n.getZ(i));
        if (colored) col.push(c[0], c[1], c[2]);
      }
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    if (colored) out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return out;
  };
  const keys = [...built.keys()];
  return { body: take([PLAN_CAR_KEY], false), rest: take(keys.filter((k) => k !== PLAN_CAR_KEY), true) };
}

/** 地形の外から霞の先までの地面。内側の縁は地形の縁の高さに合わせる */
export function farGround(terrain: THREE.BufferGeometry, color: THREE.Color): THREE.Mesh {
  terrain.computeBoundingBox();
  const bb = terrain.boundingBox!;
  const pos = terrain.getAttribute('position');
  // 縁の高さ: 32 分割した四辺で、近い頂点の高さ
  const N = 24;
  const edge: P3[] = [];
  const nearest = (x: number, z: number) => {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const pz = pos.getZ(i);
      if (px > bb.min.x + 8 && px < bb.max.x - 8 && pz > bb.min.z + 8 && pz < bb.max.z - 8) continue;
      const d = (px - x) * (px - x) + (pz - z) * (pz - z);
      if (d < bd) [bd, best] = [d, pos.getY(i)];
    }
    return best;
  };
  const corners: [number, number][] = [[bb.min.x, bb.max.z], [bb.max.x, bb.max.z], [bb.max.x, bb.min.z], [bb.min.x, bb.min.z]];
  for (let s = 0; s < 4; s++)
    for (let i = 0; i < N; i++) {
      const [x0, z0] = corners[s];
      const [x1, z1] = corners[(s + 1) % 4];
      const x = x0 + ((x1 - x0) * i) / N;
      const z = z0 + ((z1 - z0) * i) / N;
      edge.push([x, nearest(x, z) - 0.02, z]);
    }
  const mean = edge.reduce((a, p) => a + p[1], 0) / edge.length;
  const rings: P3[][] = [edge];
  for (const [k, w] of [[1.35, 0.45], [2.2, 0.85], [5, 1], [16, 1]] as [number, number][]) rings.push(edge.map((p) => [p[0] * k, p[1] + (mean - p[1]) * w - (k > 4 ? 1 : 0), p[2] * k]));
  const v: number[] = [];
  const idx: number[] = [];
  for (const r of rings) for (const p of r) v.push(...p);
  const m = edge.length;
  for (let r = 0; r + 1 < rings.length; r++)
    for (let i = 0; i < m; i++) {
      const a = r * m + i;
      const b = r * m + ((i + 1) % m);
      idx.push(a, a + m, b, b, a + m, b + m);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, farGroundMaterial(color));
  mesh.name = 'town-far-ground';
  mesh.receiveShadow = false;
  mesh.raycast = () => {};
  mesh.userData = { townAssumed: true, noShadow: true, overlay: true };
  return mesh;
}
export { hexRgb };
