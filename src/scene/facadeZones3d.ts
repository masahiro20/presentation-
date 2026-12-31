/**
 * 立面図から読んだ外壁の張り分け（model.facade。parser/elevationFinish.ts）を、出来上がった外壁の面に付ける。
 *
 * 壁・妻・幕板の立て方（building.ts・roof.ts）は変えず、できた三角形のうち「その面を向いた、いちばん外の外壁」を
 * 範囲の四角で切り分けて、材料のキーだけを ext.accent:zone-… に替える。
 * - 人が 3D で選んだ壁（wall.accent）は、図面の読みより優先（手を付けない）
 * - 材料は materials.ts が ext と仕上げの選択から決める（facadeZoneSpec）。画面でアクセント外壁の商品を選んであれば、その商品
 */
import type { BuildingModel, FacadeZone, Vec2 } from '../core/types';
import type { ExteriorStyle } from '../styles/presets';
import type { MatSpec } from '../styles/textures';
import { MeshBuilder } from './meshBuilder';
import * as THREE from 'three';

const MM = 0.001;
export const ZONE_KEY = 'ext.accent:zone';
const off = () => !!(globalThis as { __NO_FACADE_ZONES?: boolean }).__NO_FACADE_ZONES;

/** 図面の色の名前 → 色（分からなければ null） */
const TONES: [string, RegExp, string][] = [
  ['dark', /ブラック|黒|クロ|ギングロ|銀黒|チャコール|ダーク|鉄黒|墨|スミ|ディープ/, '#34383d'],
  ['brown', /コゲチャ|焦げ茶|こげ茶|ブラウン/, '#4a3b31'],
  ['light', /ホワイト|白|シロ|アイボリー/, '#eeeeea'],
  ['silver', /シルバー|銀|ステン|プラチナ|シャイングレー|パールグレー/, '#a3a9ae'],
  ['navy', /ネイビー|ブルー/, '#2f3a4a'],
  ['grey', /グレー|灰/, '#7f868c'],
];
const toneOf = (c?: string) => (c ? TONES.find(([, re]) => re.test(c))?.[0] : undefined) ?? 'none';

/** 範囲の材料のキー */
export const zoneKey = (z: Pick<FacadeZone, 'pattern' | 'kind' | 'color'>) => `${ZONE_KEY}-${z.pattern}-${z.kind}-${toneOf(z.color)}`;

/**
 * 範囲の材料。素材が図面から決まらない範囲は、外壁の色から少しだけ離した色（白い壁は淡い青みのグレー、黒い壁は一段明るく）。
 * chosen = 画面で選んだアクセント外壁の商品（'acc.none' = 外壁一色）
 */
export function facadeZoneSpec(key: string, e: Pick<ExteriorStyle, 'wall' | 'accent'>, wall: MatSpec, chosen?: string): MatSpec {
  if (chosen === 'acc.none') return wall;
  if (chosen && e.accent) return e.accent;
  const [pattern, kind, tone] = key.slice(ZONE_KEY.length + 1).split('-');
  const color = TONES.find(([t]) => t === tone)?.[2];
  const courses = pattern === 'courses';
  if (kind === 'metal') return { pattern: courses ? 'lapSiding' : 'standingSeam', color: color ?? '#6b7278', roughness: 0.78, metalness: 0.12 };
  if (kind === 'wood') return { pattern: 'wood', color: '#a5845f', color2: '#8d6d4a', roughness: 0.8, grainV: !courses };
  if (kind === 'solido' || kind === 'tile') return { pattern: 'solido', color: color ?? '#8f9296', roughness: 0.92, normalStrength: 0.6 };
  if (e.accent && !color) return e.accent;
  const base = new THREE.Color(wall.color);
  const hsl = base.getHSL({ h: 0, s: 0, l: 0 });
  const shade = hsl.l > 0.35 ? base.clone().lerp(new THREE.Color('#557191'), 0.36) : base.clone().lerp(new THREE.Color('#aab6c0'), 0.28);
  return { ...wall, ...(courses ? { pattern: 'lapSiding' as const } : {}), color: color ?? `#${shade.getHexString()}`, color2: undefined };
}

/** 張り分けの範囲がある間は、テイストのアクセント（玄関まわり・2 階だけ等の推定の位置）は出さない。位置は図面のとおりにする */
export function exteriorForFacade<T extends ExteriorStyle>(ext: T, model: BuildingModel): T {
  return !off() && model.facade?.zones.length ? { ...ext, accentRule: 'none' } : ext;
}

interface Vtx {
  p: THREE.Vector3;
  n: THREE.Vector3;
  u: number;
  v: number;
}
type Poly = Vtx[];
export type FacePoly = Poly;

/** 多角形を f(p) >= 0 の側と、残りに分ける */
export { split as splitPoly };
function split(poly: Poly, f: (p: THREE.Vector3) => number): [Poly, Poly] {
  const inn: Poly = [];
  const out: Poly = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const [da, db] = [f(a.p), f(b.p)];
    (da >= 0 ? inn : out).push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      const m: Vtx = { p: a.p.clone().lerp(b.p, t), n: a.n, u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t };
      inn.push(m);
      out.push(m);
    }
  }
  return [inn, out];
}

/** 図面 mm の向き → 3D の向き */
const dir = (v: Vec2) => new THREE.Vector3(v.x, 0, v.y);

/** できた外壁の面を、範囲ごとに切り分けて材料を替える。替えた面積（㎡）を返す */
export function paintFacade(mb: MeshBuilder, model: BuildingModel, key = 'ext.wall'): number {
  if (off() || !model.facade?.zones.length || !mb.has(key)) return 0;
  const src = mb.take(key);
  let polys: Poly[] = [];
  for (let i = 0; i < src.pos.length; i += 9)
    polys.push(
      [0, 1, 2].map((k) => ({
        p: new THREE.Vector3(src.pos[i + k * 3], src.pos[i + k * 3 + 1], src.pos[i + k * 3 + 2]),
        n: new THREE.Vector3(src.nor[i + k * 3], src.nor[i + k * 3 + 1], src.nor[i + k * 3 + 2]),
        u: src.uv[(i / 3 + k) * 2],
        v: src.uv[(i / 3 + k) * 2 + 1],
      })),
    );
  // 人が「通常」と決めた壁
  const fixed = model.floors.flatMap((f) => f.walls.filter((w) => w.exterior && w.accent === false).map((w) => ({ w, y0: f.elevation * MM - 0.4, y1: (f.elevation + f.height) * MM + 0.05 })));
  const isFixed = (p: THREE.Vector3) =>
    fixed.some(({ w, y0, y1 }) => {
      if (p.y < y0 || p.y > y1) return false;
      const [ax, az, bx, bz] = [w.a.x * MM, w.a.y * MM, w.b.x * MM, w.b.y * MM];
      const L = Math.hypot(bx - ax, bz - az) || 1;
      const t = ((p.x - ax) * (bx - ax) + (p.z - az) * (bz - az)) / L;
      const d = Math.abs((p.x - ax) * (bz - az) - (p.z - az) * (bx - ax)) / L;
      return t > -0.1 && t < L + 0.1 && d < w.thickness * MM * 0.5 + 0.06;
    });
  const mid = (q: Poly) => q.reduce((s, v) => s.add(v.p), new THREE.Vector3()).multiplyScalar(1 / q.length);
  // 張り出しを支える細い柱の面（幅 0.3m 未満で、範囲の下へ 1m より長く続く）は、範囲に頭が掛かっても塗らない
  const post = (y0: number, r: THREE.Vector3) => (q: Poly) => {
    const s = q.map((v) => v.p.dot(r));
    const y = q.map((v) => v.p.y);
    return Math.max(...s) - Math.min(...s) < 0.3 && y0 - Math.min(...y) > 1 && Math.max(...y) - y0 < 1.2;
  };
  const painted = new Map<string, Poly[]>();
  let area = 0;
  for (const z of model.facade.zones) {
    const n = dir(z.n);
    const r = dir(z.r);
    const box = { s0: z.s0 * MM, s1: z.s1 * MM, y0: z.z0 * MM, y1: z.z1 * MM };
    const isPost = post(box.y0, r);
    const facing = polys.filter((q) => q[0].n.dot(n) > 0.98 && q.some((v) => v.p.dot(r) > box.s0) && q.some((v) => v.p.dot(r) < box.s1) && q.some((v) => v.p.y > box.y0) && q.some((v) => v.p.y < box.y1));
    if (!facing.length) continue;
    // 面の奥行ごとに分け、範囲の升のうち自分がいちばん外にある割合を数える（奥の壁・中庭の壁は塗らない）
    const planes = new Map<number, Poly[]>();
    for (const q of facing) {
      const d = q[0].p.dot(n);
      const k = [...planes.keys()].find((x) => Math.abs(x - d) < 0.04) ?? d;
      planes.set(k, [...(planes.get(k) ?? []), q]);
    }
    const top = Math.min(box.y1, Math.max(...facing.flatMap((q) => q.map((v) => v.p.y))));
    const step = (len: number) => Math.min(0.1, len / 3);
    const [ds, dy] = [step(box.s1 - box.s0), step(top - box.y0)];
    if (!(ds > 0 && dy > 0)) continue;
    const front = new Map<string, number>();
    const seen = new Map<number, string[]>();
    for (const [d, qs] of planes) {
      const cells: string[] = [];
      for (let i = 0; (i + 0.5) * ds < box.s1 - box.s0; i++)
        for (let j = 0; (j + 0.5) * dy < top - box.y0; j++) {
          const s = box.s0 + (i + 0.5) * ds;
          const y = box.y0 + (j + 0.5) * dy;
          const hit = qs.some((q) => {
            let sign = 0;
            for (let k = 0; k < q.length; k++) {
              const a = q[k].p;
              const b = q[(k + 1) % q.length].p;
              const c = (b.dot(r) - a.dot(r)) * (y - a.y) - (b.y - a.y) * (s - a.dot(r));
              if (Math.abs(c) < 1e-9) continue;
              if (sign && Math.sign(c) !== sign) return false;
              sign = Math.sign(c);
            }
            return true;
          });
          if (!hit) continue;
          const id = `${i},${j}`;
          cells.push(id);
          if (!(front.get(id)! >= d)) front.set(id, d);
        }
      seen.set(d, cells);
    }
    const ok = new Set<Poly>();
    // その面の壁の下の端。範囲の下に 1.2m より短い壁が残るときは、下の端まで同じ仕上げ（立面図で下屋の屋根に隠れている所）
    const low = new Map<Poly, number>();
    for (const [d, qs] of planes) {
      const cells = seen.get(d)!;
      if (!cells.length || cells.filter((c) => front.get(c) === d).length < cells.length * 0.5) continue;
      // 張り出しの下で奥の壁の上の方だけに掛かった細い帯（立面図では張り出しの裾に隠れている。3D の裾が図面より高いと見えてしまう）
      const cols = new Map<number, number[]>();
      for (const c of cells) if (front.get(c) === d) { const [i, j] = c.split(',').map(Number); cols.set(i, [...(cols.get(i) ?? []), j]); }
      const strip = [...cols].filter(([i, js]) => js.length * dy < 1.2 && (front.get(`${i},${Math.max(...js) + 1}`) ?? -Infinity) > d + 0.04);
      if (strip.length > cols.size * 0.5) continue;
      const inS = polys.filter((q) => q[0].n.dot(n) > 0.98 && Math.abs(q[0].p.dot(n) - d) < 0.04 && Math.max(...q.map((v) => v.p.dot(r))) > box.s0 + 0.05 && Math.min(...q.map((v) => v.p.dot(r))) < box.s1 - 0.05);
      const [bot, crown] = [Math.min(...inS.flatMap((q) => q.map((v) => v.p.y))), Math.max(...inS.flatMap((q) => q.map((v) => v.p.y)))];
      // 上の階の範囲の裾が、手前の下の階の壁の天端に少し掛かっただけ（高さの推定の差）
      if (crown - box.y0 < 0.45 && top - box.y0 > 1.2) continue;
      const y0 = z.pattern === 'courses' && box.y0 - bot > 0 && box.y0 - bot < 1.2 ? bot : box.y0;
      for (const q of inS) {
        if (isPost(q)) continue;
        ok.add(q);
        low.set(q, y0);
      }
    }
    const rest: Poly[] = [];
    const k = zoneKey(z);
    for (const q of polys) {
      if (!ok.has(q) || isFixed(mid(q))) {
        rest.push(q);
        continue;
      }
      let cur: Poly = q;
      for (const f of [(p: THREE.Vector3) => p.dot(r) - box.s0, (p: THREE.Vector3) => box.s1 - p.dot(r), (p: THREE.Vector3) => p.y - low.get(q)!, (p: THREE.Vector3) => box.y1 - p.y]) {
        const [inn, out] = split(cur, f);
        if (out.length >= 3) rest.push(out);
        cur = inn;
        if (cur.length < 3) break;
      }
      if (cur.length < 3) continue;
      painted.set(k, [...(painted.get(k) ?? []), cur]);
      for (let i = 1; i + 1 < cur.length; i++) area += cur[i].p.clone().sub(cur[0].p).cross(cur[i + 1].p.clone().sub(cur[0].p)).length() / 2;
    }
    polys = rest;
  }
  const put = (k: string, qs: Poly[]) => {
    const b = { pos: [] as number[], nor: [] as number[], uv: [] as number[] };
    for (const q of qs)
      for (let i = 1; i + 1 < q.length; i++)
        for (const v of [q[0], q[i], q[i + 1]]) {
          b.pos.push(v.p.x, v.p.y, v.p.z);
          b.nor.push(v.n.x, v.n.y, v.n.z);
          b.uv.push(v.u, v.v);
        }
    if (b.pos.length) mb.put(k, b);
  };
  put(key, polys);
  for (const [k, qs] of painted) put(k, qs);
  return area;
}

/** 立面図にだけ描かれた縦格子を、その範囲のいちばん外の面の前に立てる（位置・幅・高さ・本数は図面、奥行だけ桟の幅から）。素材は図面に無いので、サッシと同じ色の細い桟にする */
export function buildFacadeLattices(mb: MeshBuilder, model: BuildingModel) {
  if (off()) return;
  for (const l of model.facade?.lattices ?? []) {
    if (l.face == null || l.count < 2) continue;
    const r = dir(l.r);
    const n = dir(l.n);
    const depth = Math.min(0.06, Math.max(0.03, l.slat * MM));
    const d = l.face * MM + 0.03 + depth / 2;
    const [y0, y1] = [l.z0 * MM, l.z1 * MM];
    const box = (s0: number, s1: number, a: number, b: number, dd: number, t: number) => {
      const c = r.clone().multiplyScalar((s0 + s1) / 2).add(n.clone().multiplyScalar(d + dd));
      const [w, th] = [s1 - s0, t];
      const half = new THREE.Vector3((Math.abs(r.x) * w + Math.abs(n.x) * th) / 2, (b - a) / 2, (Math.abs(r.z) * w + Math.abs(n.z) * th) / 2);
      const mid = new THREE.Vector3(c.x, (a + b) / 2, c.z);
      mb.aabb('ext.frame', mid.clone().sub(half), mid.clone().add(half));
    };
    const [s0, s1] = [l.s0 * MM, l.s1 * MM];
    const w = l.slat * MM;
    for (let i = 0; i < l.count; i++) {
      const s = s0 + ((s1 - s0 - w) * i) / (l.count - 1);
      box(s, s + w, y0, y1, 0, depth);
    }
    // 桟を止める横の桟（上下と、2m ごと）
    const k = Math.max(1, Math.round((y1 - y0) / 2));
    for (let i = 0; i <= k; i++) {
      const y = y0 + 0.05 + ((y1 - y0 - 0.1) * i) / k;
      box(s0, s1, y - 0.02, y + 0.02, -depth / 2 - 0.012, 0.024);
    }
  }
}
