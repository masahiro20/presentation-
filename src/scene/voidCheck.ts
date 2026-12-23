/**
 * 吹抜・階段まわりの物の点検（3D の形だけを見て、崩れを数で出す）。scripts/audit/voids.ts とテストが使う（画面では動かさない）。
 *  - pierce : 木・照明・手すり・階段などが、上の階の床・天井を突き抜けている／家具・木が、手すり・階段を貫いている
 *  - float  : どこにも付いていない部材（建物は 12mm、家具・照明は 60mm より離れた物。壁から数 cm 出した取っ手・器具は数えない）
 *  - plenum : 吹抜・階段の穴の縁で、床の厚みと天井の懐が開いたまま（幕板・壁が無く、床下や階段の裏が見える）
 *  - rail   : 吹抜に面した床の縁に、手すり・壁が無い所
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { BuildingModel, Floor, Vec2 } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { modelForBuild, stairVoidsFor } from './building';

export interface VoidIssue {
  kind: 'pierce' | 'float' | 'plenum' | 'rail';
  level: number;
  /** 図面座標 mm と高さ mm */
  at: [number, number, number];
  /** 当たった物・部材のキー */
  what: string;
  /** 数（pierce = 辺の数、float = 三角形の数）か長さ mm（plenum・rail） */
  n: number;
}

/** 三角形の束（キー付き）と、光線・近さを調べる表 */
class Soup {
  pos: number[] = [];
  key: string[] = [];
  bvh: MeshBVH;
  constructor(roots: THREE.Object3D[], only: (key: string) => boolean = () => true) {
    const v = new THREE.Vector3();
    for (const root of roots) {
      root.updateWorldMatrix(true, true);
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        const key = String(m.userData?.matKey ?? m.name);
        if (!m.isMesh || key.startsWith('f.coveGlow') || !only(key)) return;
        const p = m.geometry.getAttribute('position');
        const ix = m.geometry.index;
        const n = ix ? ix.count : p.count;
        for (let i = 0; i < n; i++) {
          v.fromBufferAttribute(p as THREE.BufferAttribute, ix ? ix.getX(i) : i).applyMatrix4(m.matrixWorld);
          this.pos.push(v.x, v.y, v.z);
          if (i % 3 === 0) this.key.push(key);
        }
      });
    }
    if (!this.key.length) {
      this.pos.push(0, -1e3, 0, 0, -1e3, 0.001, 0.001, -1e3, 0);
      this.key.push('');
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    this.bvh = new MeshBVH(geo, { indirect: true });
  }
  get size() {
    return this.key.length;
  }
  vert(tri: number, k: number, out = new THREE.Vector3()) {
    const i = (tri * 3 + (k % 3)) * 3;
    return out.set(this.pos[i], this.pos[i + 1], this.pos[i + 2]);
  }
  first(o: THREE.Vector3, d: THREE.Vector3, far: number) {
    const h = this.bvh.raycastFirst(new THREE.Ray(o, d), THREE.DoubleSide, 0, far);
    return h && h.faceIndex != null ? { distance: h.distance, key: this.key[h.faceIndex], point: h.point, normal: h.face!.normal } : null;
  }
}

const FLAT = /^(int\.(floor|wetFloor|tatami|ceiling|slab)|ext\.soffit)/;
const RAIL = /^(f\.metal|int\.stairs|f\.paintBlack)/;
const MM = 1000;
const mm = (n: number) => Math.round(n * MM);

const levelAt = (model: BuildingModel, y: number) => [...model.floors].reverse().find((f) => f.elevation <= mm(y) + 50)?.level ?? model.floors[0].level;

/** 近い物どうし（0.6m 以内・同じ組み合わせ）を 1 か所にまとめる */
function gather(kind: VoidIssue['kind'], model: BuildingModel, hits: { p: THREE.Vector3; what: string }[]): VoidIssue[] {
  const out: (VoidIssue & { p: THREE.Vector3 })[] = [];
  for (const h of hits) {
    const same = out.find((o) => o.what === h.what && o.p.distanceTo(h.p) < 0.6);
    if (same) same.n++;
    else out.push({ kind, level: levelAt(model, h.p.y), at: [mm(h.p.x), mm(h.p.z), mm(h.p.y)], what: h.what, n: 1, p: h.p });
  }
  return out.map(({ p: _p, ...o }) => o);
}

/** a の三角形の辺が、b の面を貫いている所。depth = 面の両側へ出ている長さの下限（触れているだけの物を数えない） */
function crossing(a: Soup, b: Soup, depth: number, flatOnly: boolean): { p: THREE.Vector3; what: string }[] {
  const out: { p: THREE.Vector3; what: string }[] = [];
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let t = 0; t < a.size; t++)
    for (let k = 0; k < 3; k++) {
      a.vert(t, k, p);
      a.vert(t, k + 1, q);
      const L = d.subVectors(q, p).length();
      if (L < depth * 2) continue;
      d.divideScalar(L);
      const h = b.first(p.clone(), d.clone(), L);
      if (!h) continue;
      const cos = Math.abs(h.normal.dot(d));
      if (h.distance * cos < depth || (L - h.distance) * cos < depth) continue;
      if (flatOnly) {
        if (Math.abs(h.normal.y) < 0.7) continue;
        // 床板に埋まっているだけの足元（ささらの下端・棚の台輪）は見えない: 床より 25cm 以上下まで続く物だけ
        if (/^int\.(floor|wetFloor|tatami)/.test(h.key) && !a.key[t].startsWith('l.') && h.point.y - Math.min(p.y, q.y) < 0.25) continue;
        // 穴の縁に沿って納まる部材（階段の桁・壁の手すり）は、床の小口に触れているだけ: まわり 6cm にも床が続いている所だけ
        if (![[0.06, 0], [-0.06, 0], [0, 0.06], [0, -0.06]].every(([x, z]) => b.first(h.point.clone().add(new THREE.Vector3(x, 0.02, z)), new THREE.Vector3(0, -1, 0), 0.04))) continue;
      }
      out.push({ p: h.point.clone(), what: `${a.key[t]} × ${h.key}` });
    }
  return out;
}

/** 床・天井の突き抜けと、家具・木と手すり・階段の貫き */
export function findPierces(model: BuildingModel, building: THREE.Object3D, furniture: THREE.Object3D): VoidIssue[] {
  const flat = new Soup([building], (k) => FLAT.test(k));
  const rail = new Soup([building], (k) => RAIL.test(k));
  const fur = new Soup([furniture]);
  return gather('pierce', model, [...crossing(fur, flat, 0.03, true), ...crossing(rail, flat, 0.03, true), ...crossing(fur, rail, 0.004, false), ...crossing(rail, fur, 0.004, false)]);
}

/** どこにも付いていない部材: 頂点を共有する三角形を 1 つの部材とし、12mm 以内の部材どうしをつなぐ。いちばん大きい固まり（建物）につながらない物を返す */
export function findFloating(model: BuildingModel, roots: THREE.Object3D[], tol = 0.012, tolFur = 0.06): VoidIssue[] {
  const s = new Soup(roots);
  const up = Array.from({ length: s.size }, (_, i) => i);
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const seen = new Map<string, number>();
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (let t = 0; t < s.size; t++)
    for (let k = 0; k < 3; k++) {
      s.vert(t, k, p);
      const id = `${Math.round(p.x * 2000)},${Math.round(p.y * 2000)},${Math.round(p.z * 2000)}`;
      const o = seen.get(id);
      if (o == null) seen.set(id, t);
      else up[root(t)] = root(o);
    }
  const c = new THREE.Vector3();
  const near = new THREE.Vector3();
  let reach = tol;
  const touch = (t: number, at: THREE.Vector3) => {
    s.bvh.shapecast({
      intersectsBounds: (box) => box.distanceToPoint(at) <= reach,
      intersectsTriangle: (tri, i) => {
        // indirect の表なので、三角形の番号は元の並びに引き直されて来る
        if (root(i) !== root(t) && tri.closestPointToPoint(at, near).distanceTo(at) <= reach) up[root(i)] = root(t);
        return false;
      },
    });
  };
  for (let t = 0; t < s.size; t++)
    for (let k = 0; k < 3; k++) {
      s.vert(t, k, p);
      s.vert(t, k + 1, q);
      const L = p.distanceTo(q);
      const n = Math.max(1, Math.ceil(L / 0.06));
      // 貫いて付いている部材（横桟と支柱）
      if (L > 1e-4) for (const h of s.bvh.raycast(new THREE.Ray(p.clone(), q.clone().sub(p).normalize()), THREE.DoubleSide, 0, L)) if (h.faceIndex != null) up[root(h.faceIndex)] = root(t);
      for (let i = 0; i <= n; i++) touch(t, c.copy(p).lerp(q, i / n));
    }
  const grouped = () => {
    const size = new Map<number, number[]>();
    for (let t = 0; t < s.size; t++) {
      const r = root(t);
      const g = size.get(r);
      if (g) g.push(t);
      else size.set(r, [t]);
    }
    return [...size.values()].sort((a, b) => b.length - a.length);
  };
  // 家具・照明だけの固まりは、もう少し離れた所まで見る
  reach = tolFur;
  for (const g of grouped().slice(1)) {
    if (!g.every((t) => /^[fl]\./.test(s.key[t]))) continue;
    for (const t of g)
      for (let k = 0; k < 3; k++) {
        s.vert(t, k, p);
        s.vert(t, k + 1, q);
        const n = Math.max(1, Math.ceil(p.distanceTo(q) / 0.1));
        for (let i = 0; i <= n; i++) touch(t, c.copy(p).lerp(q, i / n));
      }
  }
  const groups = grouped();
  return groups.slice(1).map((g) => {
    const m = new THREE.Vector3();
    for (const t of g) m.add(s.vert(t, 0, p));
    m.divideScalar(g.length);
    return { kind: 'float' as const, level: levelAt(model, m.y), at: [mm(m.x), mm(m.z), mm(m.y)] as [number, number, number], what: [...new Set(g.map((t) => s.key[t]))].join('+'), n: g.length };
  });
}

/** 穴の縁の線分（長方形の穴は、隣り合う穴と接する辺も含む）と、穴の内側の向き */
function holeEdges(model: BuildingModel, f: Floor): { a: Vec2; b: Vec2; nx: number; ny: number }[] {
  const loops: Vec2[][] = f.rooms.filter((r) => r.type === 'void' && r.polygon.length >= 3).map((r) => r.polygon);
  const inVoid = (x: number, y: number) => loops.some((l) => pointInPolygon({ x, y }, l));
  for (const r of stairVoidsFor(model, f, false)) {
    if (inVoid((r.minX + r.maxX) / 2, (r.minY + r.maxY) / 2)) continue;
    loops.push([{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }]);
  }
  return loops.flatMap((l) =>
    l.flatMap((a, i) => {
      const b = l[(i + 1) % l.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 20) return [];
      let nx = -(b.y - a.y) / L;
      let ny = (b.x - a.x) / L;
      if (!pointInPolygon({ x: (a.x + b.x) / 2 + nx * 5, y: (a.y + b.y) / 2 + ny * 5 }, l)) {
        nx = -nx;
        ny = -ny;
      }
      return [{ a, b, nx, ny }];
    }),
  );
}

/** 縁に沿って 100mm ごとに調べ、続く所を 1 か所にまとめる（200mm 以上） */
function alongEdges(kind: 'plenum' | 'rail', model: BuildingModel, f: Floor, open: (x: number, y: number, nx: number, ny: number) => boolean, yMm: number, what: string): VoidIssue[] {
  const out: VoidIssue[] = [];
  for (const e of holeEdges(model, f)) {
    const L = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    const n = Math.max(1, Math.round(L / 100));
    let from = -1;
    for (let k = 0; k <= n; k++) {
      const u = (k + 0.5) / n;
      const on = k < n && open(e.a.x + (e.b.x - e.a.x) * u, e.a.y + (e.b.y - e.a.y) * u, e.nx, e.ny);
      if (on && from < 0) from = k;
      if (on || from < 0) continue;
      const len = ((k - from) / n) * L;
      const c = (from + k) / 2 / n;
      if (len >= 199) out.push({ kind, level: f.level, at: [Math.round(e.a.x + (e.b.x - e.a.x) * c), Math.round(e.a.y + (e.b.y - e.a.y) * c), Math.round(yMm)], what, n: Math.round(len) });
      from = -1;
    }
  }
  return out;
}

/** 吹抜・階段の穴の縁の、懐のふさがり（plenum）と手すり・壁（rail） */
export function findOpenEdges(input: BuildingModel, building: THREE.Object3D): VoidIssue[] {
  const model = modelForBuild(input);
  const s = new Soup([building]);
  const out: VoidIssue[] = [];
  const hit = (x: number, y: number, h: number, dx: number, dy: number, far: number) => s.first(new THREE.Vector3(x / MM, h / MM, y / MM), new THREE.Vector3(dx, 0, dy), far / MM);
  model.floors.forEach((f, i) => {
    const lo = model.floors[i - 1];
    if (!lo) return;
    const ceil = lo.elevation + lo.ceilingHeight;
    if (f.elevation - ceil > 60) {
      // 床の少し下（床板の裏）と、天井の少し上の 2 つの高さ
      const ys = [f.elevation - 100, ceil + 60];
      out.push(
        ...alongEdges('plenum', model, f, (x, y, nx, ny) => {
          const openAt = ys.some((h) => !hit(x + nx * 200, y + ny * 200, h, -nx, -ny, 400));
          if (!openAt) return false;
          // 向こう側も穴のとき（吹抜と階段の境など）は、上の階に壁が立っている所だけを数える（壁の下が開いて宙に浮く）
          const beyond = f.rooms.find((r) => pointInPolygon({ x: x - nx * 200, y: y - ny * 200 }, r.polygon));
          const holeBeyond = beyond?.type === 'void' || stairVoidsFor(model, f).some((r) => x - nx * 200 > r.minX && x - nx * 200 < r.maxX && y - ny * 200 > r.minY && y - ny * 200 < r.maxY);
          return !holeBeyond || [300, 1500].every((h) => !!hit(x + nx * 200, y + ny * 200, f.elevation + h, -nx, -ny, 400));
        }, (f.elevation + ceil) / 2, '床と天井の間'),
      );
    }
    out.push(
      ...alongEdges('rail', model, f, (x, y, nx, ny) => {
        const r = f.rooms.find((q) => pointInPolygon({ x: x - nx * 250, y: y - ny * 250 }, q.polygon));
        const here = f.rooms.find((q) => pointInPolygon({ x: x + nx * 100, y: y + ny * 100 }, q.polygon));
        if (here?.type !== 'void' || !r || r.type === 'void' || r.type === 'stairs' || OUTDOOR_TYPES.includes(r.type)) return false;
        if (stairVoidsFor(model, f).some((q) => x - nx * 250 > q.minX && x - nx * 250 < q.maxX && y - ny * 250 > q.minY && y - ny * 250 < q.maxY)) return false;
        // 横桟（床 +550〜565）と上の手すり（+1088〜1100）の高さ
        return [555, 1094].some((h) => !hit(x + nx * 200, y + ny * 200, f.elevation + h, -nx, -ny, 450));
      }, f.elevation, '手すり・壁'),
    );
  });
  return out;
}

export function checkVoids(model: BuildingModel, building: THREE.Object3D, furniture: THREE.Object3D): VoidIssue[] {
  return [...findPierces(model, building, furniture), ...findOpenEdges(model, building), ...findFloating(model, [building, furniture])];
}
