/**
 * 図面の車の記号の所に置く車（自前の形。実在の車種・ロゴ・外部のモデルは使わない）。
 *
 * 背の低い 5 ドアの形: 車体は前後 12 か所の断面をつないだ 1 枚の面（角の立った箱にしない）、窓まわりはガラス・柱・屋根を分ける。
 * 建物が主役なので、色は落ち着いた濃いグレー。街並みの白い車（town.ts。背景用の箱）とは別の物。1 台 1,500 面以下。
 */
import * as THREE from 'three';
import { MeshBuilder, V } from './meshBuilder';

export const PLAN_CAR_KEY = 'l.planCar';
/** 樹脂・グリル・タイヤハウス・窓枠の黒 */
const DARK = 'x.tire';
const GLASS = 'x.carGlass';
const METAL = 'x.steel';
const LAMP = 'x.carLamp';
const TAIL = 'x.carTail';

/** 断面: 前からの位置 x（前が +）・ボンネット〜荷室の上端 top・下端 bot・半幅 w */
const STATIONS: [number, number, number, number][] = [
  [2.2, 0.66, 0.36, 0.62],
  [2.17, 0.76, 0.28, 0.72],
  [2.05, 0.84, 0.23, 0.81],
  [1.8, 0.9, 0.21, 0.87],
  [1.35, 0.965, 0.21, 0.895],
  [0.9, 1.0, 0.21, 0.9],
  [0.0, 1.0, 0.21, 0.9],
  [-1.0, 1.02, 0.21, 0.9],
  [-1.6, 1.05, 0.22, 0.89],
  [-1.95, 1.05, 0.25, 0.86],
  [-2.12, 1.0, 0.3, 0.8],
  [-2.17, 0.84, 0.38, 0.74],
];
/** 断面の形: 半幅に対する割合・下端から上端までの割合 */
const SECTION: [number, number][] = [
  [0.86, 0],
  [0.975, 0.12],
  [1, 0.42],
  [0.985, 0.72],
  [0.945, 0.9],
  [0.86, 0.985],
  [0.45, 1.03],
];

export function buildPlanCar(mb: MeshBuilder, c: THREE.Vector3, dir: THREE.Vector3): void {
  const d = dir.clone().setY(0).normalize();
  const s = V(-d.z, 0, d.x);
  const m = new THREE.Matrix4().makeBasis(d, V(0, 1, 0), s).setPosition(c);
  /** 格子の面（なめらかな法線）。右手系: d × 上 = s */
  const grid = (key: string, rows: THREE.Vector3[][], flip = false) => {
    const g = new THREE.BufferGeometry();
    const n = rows[0].length;
    g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flat().flatMap((p) => [p.x, p.y, p.z]), 3));
    const idx: number[] = [];
    for (let i = 0; i + 1 < rows.length; i++)
      for (let j = 0; j + 1 < n; j++) {
        const [a, b, e, f] = [i * n + j, i * n + j + 1, (i + 1) * n + j, (i + 1) * n + j + 1];
        if (flip) idx.push(a, b, e, b, f, e);
        else idx.push(a, e, b, b, e, f);
      }
    g.setIndex(idx);
    g.computeVertexNormals();
    mb.addGeometry(key, g, m);
    g.dispose();
  };
  const P = (x: number, y: number, z: number) => V(x, y, z);
  // ---- 車体 ----
  const ring = ([x, top, bot, w]: [number, number, number, number]) => {
    const h = top - bot;
    const half = SECTION.map(([k, t]) => P(x, bot + h * t, w * k));
    return [...half, P(x, bot + h * 1.035, 0), ...half.slice().reverse().map((p) => P(p.x, p.y, -p.z))];
  };
  const rows = STATIONS.map(ring);
  grid(PLAN_CAR_KEY, rows, true);
  // 前後の端を閉じる（下端どうし・上端どうしをつなぐ格子）
  const cap = (r: THREE.Vector3[], front: boolean) => {
    const n = SECTION.length;
    const L = r.slice(0, n + 1);
    const R = r.slice(n).reverse();
    grid(PLAN_CAR_KEY, L.map((p, i) => [p, R[i]]), front);
  };
  cap(rows[0], true);
  cap(rows[rows.length - 1], false);

  // ---- 窓まわり: 腰の線（下）から屋根（上）へすぼまる ----
  const BELT = 0.985;
  const low: [number, number][] = [[1.02, 0.7], [0.72, 0.79], [-0.25, 0.8], [-1.15, 0.79], [-1.92, 0.74]];
  const high: [number, number, number][] = [[0.22, 0.53, 1.43], [0.1, 0.585, 1.455], [-0.4, 0.6, 1.49], [-1.1, 0.59, 1.475], [-1.62, 0.55, 1.4]];
  for (const sg of [1, -1]) {
    const lo = low.map(([x, z]) => P(x, BELT, z * sg));
    const hi = high.map(([x, z, y]) => P(x, y, z * sg));
    // 横のガラスと、後ろの柱（車体色）
    grid(GLASS, [lo.slice(0, 4), hi.slice(0, 4)], sg < 0);
    grid(PLAN_CAR_KEY, [lo.slice(3), hi.slice(3)], sg < 0);
    // 柱: 前（車体色）・中（黒）
    const strip = (key: string, a: THREE.Vector3, b: THREE.Vector3, w0: number, w1: number) => {
      const o = 0.008 * sg;
      grid(key, [[P(a.x + w0, a.y, a.z + o), P(a.x - w0, a.y, a.z + o)], [P(b.x + w1, b.y, b.z + o), P(b.x - w1, b.y, b.z + o)]], sg < 0);
    };
    strip(PLAN_CAR_KEY, lo[1].clone().lerp(lo[0], 0.55), hi[1].clone().lerp(hi[0], 0.4), 0.07, 0.035);
    strip(DARK, P(-0.2, BELT, 0.8 * sg), P(-0.32, 1.485, 0.598 * sg), 0.045, 0.035);
    // ミラー
    const mir = (x: number, y0: number, y1: number, z0: number, z1: number) => [P(x, y0, z0 * sg), P(x, y0, z1 * sg), P(x, (y0 + y1) / 2, (z1 + 0.012) * sg), P(x, y1, z1 * sg), P(x, y1, z0 * sg), P(x, y0, z0 * sg)];
    grid(PLAN_CAR_KEY, [mir(0.63, 1.0, 1.125, 0.85, 1.0), mir(0.7, 1.0, 1.125, 0.85, 1.0), mir(0.76, 1.03, 1.1, 0.86, 0.96), mir(0.765, 1.06, 1.07, 0.9, 0.92)], sg < 0);
    grid(GLASS, [[P(0.63, 1.0, 0.85 * sg), P(0.63, 1.0, 1.0 * sg)], [P(0.63, 1.125, 0.85 * sg), P(0.63, 1.125, 1.0 * sg)]], sg < 0);
  }
  // 前後のガラス（表と裏: 斜め後ろから見たとき、向こう側の柱が素通しに見えないように）
  const wind = [[P(1.02, BELT, 0.7), P(1.08, BELT, 0), P(1.02, BELT, -0.7)], [P(0.22, 1.43, 0.53), P(0.27, 1.445, 0), P(0.22, 1.43, -0.53)]];
  const rear = [[P(-1.92, 1.04, 0.72), P(-1.97, 1.04, 0), P(-1.92, 1.04, -0.72)], [P(-1.65, 1.37, 0.56), P(-1.69, 1.38, 0), P(-1.65, 1.37, -0.56)]];
  for (const f of [true, false]) {
    grid(GLASS, wind, f);
    grid(GLASS, rear, f);
  }
  // 屋根: ガラスの上端より少し外へ、中央がわずかに高い
  const roof = high.map(([x, z, y], i) => {
    const xx = i === 0 ? x + 0.03 : i === high.length - 1 ? x - 0.12 : x;
    return [P(xx, y - 0.03, z + 0.022), P(xx, y + 0.012, z - 0.02), P(xx, y + 0.045, z * 0.5), P(xx, y + 0.052, 0), P(xx, y + 0.045, -z * 0.5), P(xx, y + 0.012, -z + 0.02), P(xx, y - 0.03, -z - 0.022)];
  });
  const lip = (r: THREE.Vector3[], dx: number) => r.map((p) => P(p.x + dx, p.y - 0.045, p.z * 0.97));
  grid(PLAN_CAR_KEY, [lip(roof[0], -0.02), ...roof, lip(roof[roof.length - 1], 0.05)], true);

  // ---- 足まわり・樹脂の部品 ----
  const box = (key: string, x: number, y: number, z: number, lx: number, ly: number, lz: number) => mb.box(key, P(x, y, z).applyMatrix4(m), d, lx, ly, lz);
  for (const sg of [1, -1]) {
    // 裾の黒い帯
    box(DARK, 0, 0.2, 0.845 * sg, 2.0, 0.13, 0.1);
    for (const x of [1.36, -1.34]) {
      disc(DARK, x, 0.335, 0.906 * sg, 0.4, 0.02, sg, 18);
      disc(DARK, x, 0.325, 0.918 * sg, 0.325, 0.2, sg, 18);
      disc(METAL, x, 0.325, 0.922 * sg, 0.215, 0.012, sg, 14);
      disc(DARK, x, 0.325, 0.926 * sg, 0.055, 0.006, sg, 8);
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + 0.3;
        const [r0, r1, h] = [0.07, 0.2, 0.034];
        const q = (r: number, t: number) => P(x + Math.cos(a) * r - Math.sin(a) * t, 0.325 + Math.sin(a) * r + Math.cos(a) * t, 0.924 * sg);
        const v = [q(r0, -h * 0.5), q(r1, -h * 1.5), q(r1, h * 1.5), q(r0, h * 0.5)];
        grid(DARK, [[v[0], v[1]], [v[3], v[2]]], sg > 0);
      }
    }
    // 戸の継ぎ目・取っ手
    for (const x of [0.78, -0.24, -1.12]) box(DARK, x, 0.36, 0.893 * sg, 0.007, 0.6, 0.02);
    for (const x of [-0.08, -0.98]) box(DARK, x, 0.855, 0.89 * sg, 0.15, 0.022, 0.014);
    // 前後の灯
    skin(LAMP, 1, 3, 3, 4.2, sg);
    skin(TAIL, 8.6, 10.4, 3, 4.1, sg);
  }
  box(DARK, 2.15, 0.37, 0, 0.115, 0.1, 1.1);
  box(DARK, 2.16, 0.6, 0, 0.09, 0.05, 1.0);
  box(DARK, -2.115, 0.38, 0, 0.125, 0.12, 1.24);
  box('l.gardenWallCap', 2.195, 0.5, 0, 0.012, 0.11, 0.33);
  box('l.gardenWallCap', -2.165, 0.6, 0, 0.012, 0.11, 0.33);

  /** 車体の面に沿った部品（灯）: 断面 i0〜i1・断面の中の j0〜j1 を、6mm 外へ写した面 */
  function skin(key: string, i0: number, i1: number, j0: number, j1: number, sg: number) {
    const at = (i: number, j: number) => {
      const lerp = (r: THREE.Vector3[]) => r[Math.floor(j)].clone().lerp(r[Math.min(r.length - 1, Math.floor(j) + 1)], j - Math.floor(j));
      const a = lerp(rows[Math.floor(i)]).lerp(lerp(rows[Math.min(rows.length - 1, Math.floor(i) + 1)]), i - Math.floor(i));
      const x = a.x + Math.sign(a.x) * 0.006;
      return P(x, a.y + 0.002, (a.z + 0.007) * sg);
    };
    const js = [j0, Math.min(j1, Math.floor(j0) + 1), j1];
    const is = Array.from({ length: Math.ceil(i1 - i0) + 1 }, (_, k) => Math.min(i1, k === 0 ? i0 : Math.floor(i0) + k)).concat(i1 % 1 ? [i1] : []);
    grid(key, is.map((i) => js.map((j) => at(i, j))), sg > 0);
  }

  /** 車の横向きの円盤（外の面と縁だけ） */
  function disc(key: string, x: number, y: number, z: number, r: number, t: number, sg: number, n: number) {
    const rim = (rr: number, zz: number) => Array.from({ length: n + 1 }, (_, i) => P(x + Math.cos((i / n) * Math.PI * 2) * rr, Math.max(r > 0.35 ? 0.2 : 0, y + Math.sin((i / n) * Math.PI * 2) * rr), zz));
    grid(key, [rim(0, z), rim(r, z)], sg < 0);
    if (t > 0.05) grid(key, [rim(r, z), rim(r, z - t * sg)], sg < 0);
  }
}
