/**
 * 植栽が入れる空間。
 * 建物（壁・上の階・軒・屋根・バルコニー・玄関の庇）と塀を「柱状の立体」の集まりとして持ち、点からの離れを返す。
 * 木の幹・枝・葉、低木、景石は、この離れが足りる所にだけ置く（壁・窓・軒・屋根・塀を突き抜けない）。
 *
 * 立体の決め方（建築の決まり）:
 *  - 各階の外形は、その階の床の下端から上は全部建物（上に屋根が載るので、屋根の上にも枝葉を出さない）。
 *    いちばん下の階は地面から。上の階が下の階より張り出していれば、張り出しの下（床の下端より下）は空いている
 *  - 屋根が載る辺（上の階の壁が同じ位置に立っていない辺）は、軒の高さから上を、軒の出の分だけ外へ広げる
 *  - 上の階の部屋（バルコニーなど、外形の外に出ているもの）も、床の下端から上は建物
 *  - 玄関の庇は、戸の前の 1.3m・戸の幅＋両側 0.6m・高さ 2m から上
 *  - 外形の外に立つ壁（袖壁・目隠しの壁・離れの壁）は、壁の天端より下で、壁の面まで
 *  - 塀は、天端より下で、芯から 0.12m
 */
import * as THREE from 'three';
import { MM, type BuildingMeta } from './building';

/** 柱状の立体: 平面の多角形（pad だけ外へ広げる）× 高さ y0〜y1 */
interface Prism {
  poly: THREE.Vector2[];
  y0: number;
  y1: number;
  pad: number;
  /** この立体が効かない場所（軒の出ない辺の前など） */
  skip?: (x: number, z: number) => boolean;
  /** 平面の範囲（pad を含む）。遠い立体を早く飛ばすのに使う */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface PlantFence {
  a: THREE.Vector3;
  b: THREE.Vector3;
  top: number;
}

export interface PlantSpace {
  /** 点から、いちばん近い建物・塀までの離れ (m)。中に入っていれば 0 以下 */
  clearance(p: THREE.Vector3): number;
  /** 離れが増える水平の向き（単位ベクトル。平らな所では長さ 0） */
  away(p: THREE.Vector3): THREE.Vector3;
  /** その位置の真上にある建物（上の階・バルコニー・軒・庇）の下端の高さ。地面から建物なら 0、何も無ければ Infinity */
  ceilingAt(x: number, z: number, pad?: number): number;
  /** 1 階の外形（壁芯）までの水平の離れ。中なら負 */
  wallDistance(x: number, z: number): number;
}

/** 多角形（x・y = ワールドの x・z）へのいちばん近い点と距離。inside = 中 */
export function nearestOnPolygon(x: number, z: number, poly: THREE.Vector2[]): { d: number; px: number; pz: number; inside: boolean } {
  let best = Infinity;
  let px = x;
  let pz = z;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a.y > z !== c.y > z && x < ((c.x - a.x) * (z - a.y)) / (c.y - a.y) + a.x) inside = !inside;
    const dx = c.x - a.x;
    const dz = c.y - a.y;
    const L2 = dx * dx + dz * dz || 1;
    const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.y) * dz) / L2));
    const qx = a.x + dx * u;
    const qz = a.y + dz * u;
    const d = Math.hypot(x - qx, z - qz);
    if (d < best) {
      best = d;
      px = qx;
      pz = qz;
    }
  }
  return { d: best, px, pz, inside };
}

/** 外壁の厚みの半分（外形は壁芯なので、面までの分）と、塗り厚・見込みのゆとり */
const WALL_HALF = 0.11;
/** 床の下端（床の高さから、床組・天井ふところの分だけ下） */
const FLOOR_DEPTH = 0.45;

/**
 * @param eaveM 軒の出 (m)
 * @param fences 塀（あとから足された分も見る。配列をそのまま持つ）
 */
export function plantSpaceOf(meta: BuildingMeta, eaveM: number, fences: PlantFence[] = []): PlantSpace {
  const prisms: Prism[] = [];
  const addPrism = (poly: THREE.Vector2[], y0: number, pad: number, skip?: Prism['skip']) => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const q of poly) {
      x0 = Math.min(x0, q.x);
      x1 = Math.max(x1, q.x);
      z0 = Math.min(z0, q.y);
      z1 = Math.max(z1, q.y);
    }
    prisms.push({ poly, y0, y1: Infinity, pad, skip, x0: x0 - pad, x1: x1 + pad, z0: z0 - pad, z1: z1 + pad });
  };
  const levels = meta.outlines.slice().sort((a, b) => a.level - b.level);
  const insideAny = (x: number, z: number, polys: THREE.Vector2[][]) => polys.some((pl) => pl.length >= 3 && nearestOnPolygon(x, z, pl).inside);
  levels.forEach((o, i) => {
    const upper = levels.slice(i + 1).flatMap((u) => u.polys);
    const idx = meta.outlines.indexOf(o);
    const top = meta.wallTop[idx] ?? meta.topY;
    for (const poly of o.polys) {
      if (poly.length < 3) continue;
      addPrism(poly, i === 0 ? -Infinity : o.y - FLOOR_DEPTH, WALL_HALF);
      // 軒: 屋根が載る辺の前だけ（すぐ内側に上の階が立っている辺は、壁がそのまま上へ続くので軒は無い）
      const e = Math.max(0, eaveM);
      addPrism(
        poly,
        top - 0.3 - e * 0.6,
        WALL_HALF + e + 0.1,
        upper.length
          ? (x, z) => {
              const n = nearestOnPolygon(x, z, poly);
              if (n.inside || n.d < 1e-6) return false;
              const k = 0.3 / n.d;
              return insideAny(n.px + (n.px - x) * k, n.pz + (n.pz - z) * k, upper);
            }
          : undefined,
      );
    }
  });
  // 上の階の部屋（外形の外に出たバルコニーなど）
  const lowest = levels[0]?.level ?? 1;
  for (const ri of meta.rooms) {
    if (ri.floor.level <= lowest || ri.poly.length < 3) continue;
    // その階の外形の中に納まっている部屋は、外形の立体と同じ（数えるだけ無駄なので持たない）。
    // 角と辺の途中の点が全部、外形の中（線の上を含む）にあること。棟と棟の間に架かるバルコニーは、辺の途中が外に出る
    const o = levels.find((l) => l.level === ri.floor.level);
    const polys = o?.polys.filter((pl) => pl.length >= 3) ?? [];
    const within = (x: number, z: number) => polys.some((pl) => {
      const n = nearestOnPolygon(x, z, pl);
      return n.inside || n.d < 0.02;
    });
    const covered = !!o && ri.floorY >= o.y - 0.01 && ri.poly.every((a, k) => {
      const c = ri.poly[(k + 1) % ri.poly.length];
      return [0, 0.25, 0.5, 0.75].every((t) => within(a.x + (c.x - a.x) * t, a.y + (c.y - a.y) * t));
    });
    if (!covered) addPrism(ri.poly, ri.floorY - FLOOR_DEPTH, WALL_HALF);
  }
  // 玄関の庇と、戸の前
  const ent = meta.entrance;
  if (ent) {
    const n = new THREE.Vector3(ent.outward.x, 0, ent.outward.z).normalize();
    const u = new THREE.Vector3(-n.z, 0, n.x);
    const hw = ent.width / 2 + 0.6;
    const c = (a: number, d: number) => new THREE.Vector2(ent.pos.x + u.x * a + n.x * d, ent.pos.z + u.z * a + n.z * d);
    addPrism([c(-hw, -0.2), c(hw, -0.2), c(hw, 1.3), c(-hw, 1.3)], 2.0, 0.1);
  }

  // 外形の外に立つ壁（袖壁・目隠しの壁・離れの壁）: 外形の立体に入らないので、線として持つ
  const segs: { ax: number; az: number; bx: number; bz: number; y0: number; y1: number; half: number }[] = [];
  for (const f of new Set(meta.rooms.map((ri) => ri.floor))) {
    const o = meta.outlines.find((x) => x.level === f.level);
    if (!o) continue;
    const top = meta.wallTop[meta.outlines.indexOf(o)] ?? meta.topY;
    const polys = o.polys.filter((pl) => pl.length >= 3);
    const sd = (x: number, z: number) => Math.min(Infinity, ...polys.map((pl) => {
      const n = nearestOnPolygon(x, z, pl);
      return n.inside ? -n.d : n.d;
    }));
    for (const w of f.walls) {
      const ax = w.a.x * MM;
      const az = w.a.y * MM;
      const bx = w.b.x * MM;
      const bz = w.b.y * MM;
      // 外形の線の上・内側の壁は、外形の立体に含まれている
      if (Math.max(sd(ax, az), sd(bx, bz), sd((ax + bx) / 2, (az + bz) / 2)) < 0.05) continue;
      segs.push({ ax, az, bx, bz, y0: f.level === lowest ? -Infinity : o.y - FLOOR_DEPTH, y1: w.topMm != null ? o.y + Math.max(300, w.topMm) * MM : top, half: (w.thickness * MM) / 2 + 0.03 });
    }
  }
  const segDist = (ax: number, az: number, bx: number, bz: number, y0: number, y1: number, half: number, p: THREE.Vector3): number => {
    const dx = bx - ax;
    const dz = bz - az;
    const L2 = dx * dx + dz * dz || 1;
    const u = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / L2));
    const h = Math.hypot(p.x - ax - dx * u, p.z - az - dz * u) - half;
    const v = Math.max(y0 - p.y, p.y - y1);
    return h <= 0 && v <= 0 ? Math.max(h, v) : Math.hypot(Math.max(h, 0), Math.max(v, 0));
  };

  const prismDist = (pr: Prism, p: THREE.Vector3): number => {
    const n = nearestOnPolygon(p.x, p.z, pr.poly);
    const h = (n.inside ? -n.d : n.d) - pr.pad;
    const v = Math.max(pr.y0 - p.y, p.y - pr.y1);
    if (h <= 0 && v <= 0) return Math.max(h, v);
    return Math.hypot(Math.max(h, 0), Math.max(v, 0));
  };
  const clearance = (p: THREE.Vector3): number => {
    let d = Infinity;
    for (const pr of prisms) {
      // 遠い立体は飛ばす（高さだけ・平面の範囲だけで、今の離れより遠いと分かる分）
      if (pr.y0 - p.y >= d) continue;
      if (Math.max(pr.x0 - p.x, p.x - pr.x1, pr.z0 - p.z, p.z - pr.z1) >= d) continue;
      const e = prismDist(pr, p);
      // 効かない場所かどうか（軒の出ない辺の前）は、離れが縮むときだけ調べる
      if (e >= d || pr.skip?.(p.x, p.z)) continue;
      d = e;
    }
    for (const g of segs) d = Math.min(d, segDist(g.ax, g.az, g.bx, g.bz, g.y0, g.y1, g.half, p));
    for (const f of fences) d = Math.min(d, segDist(f.a.x, f.a.z, f.b.x, f.b.z, -Infinity, f.top + 0.03, 0.12, p));
    return d;
  };
  const q = new THREE.Vector3();
  const away = (p: THREE.Vector3): THREE.Vector3 => {
    const e = 0.06;
    const gx = clearance(q.set(p.x + e, p.y, p.z)) - clearance(q.set(p.x - e, p.y, p.z));
    const gz = clearance(q.set(p.x, p.y, p.z + e)) - clearance(q.set(p.x, p.y, p.z - e));
    const g = new THREE.Vector3(gx, 0, gz);
    return g.lengthSq() < 1e-10 ? g.set(0, 0, 0) : g.normalize();
  };
  const ceilingAt = (x: number, z: number, pad = 0): number => {
    let y = Infinity;
    for (const pr of prisms) {
      if (pr.skip?.(x, z)) continue;
      const n = nearestOnPolygon(x, z, pr.poly);
      if ((n.inside ? -n.d : n.d) - pr.pad - pad > 0) continue;
      y = Math.min(y, pr.y0 === -Infinity ? 0 : pr.y0);
    }
    return y;
  };
  const ground = levels[0]?.polys.filter((pl) => pl.length >= 3) ?? [];
  const wallDistance = (x: number, z: number): number => {
    let d = Infinity;
    for (const pl of ground) {
      const n = nearestOnPolygon(x, z, pl);
      d = Math.min(d, n.inside ? -n.d : n.d);
    }
    return d;
  };
  return { clearance, away, ceilingAt, wallDistance };
}

/**
 * 植栽の根もとが、地下の階（地面より下の躯体）の真上に来ているか。3D には描かない:
 * 根もとは地面の高さから生やすので、幹が地下の部屋の天井から突き出して見えた。__NO_PLANT_OVER_BASEMENT で切る
 */
export function rootedOverBasement(pl: { x: number; z: number }, meta: Pick<BuildingMeta, 'outlines'>): boolean {
  if ((globalThis as { __NO_PLANT_OVER_BASEMENT?: boolean }).__NO_PLANT_OVER_BASEMENT) return false;
  return meta.outlines.some((o) => o.level <= 0 && o.y < -0.5 && o.polys.some((p) => p.length >= 3 && nearestOnPolygon(pl.x, pl.z, p).inside));
}

// ---- 切断表示（断面・輪切り）で、切った手前の植栽・添景を隠す判定 ----
// 切断面は (nx, 0, nz) の向きの側を取り除く。d = 面上の点·n（ワールド m）

/** 断面で、植栽（根もと x・z、枝張り r）が切断面より取り除く側に掛かるか */
export function plantInFrontOfSection(pl: { x: number; z: number; r: number }, sec: { nx: number; nz: number; d: number }): boolean {
  return sec.nx * pl.x + sec.nz * pl.z + pl.r > sec.d;
}

/**
 * 断面で、添景（平面の範囲 box）を隠すか。
 *  - 切断面より取り除く側に全部ある（残す側に 0.2m も出ていない）: 隠す（切り口の前に立って、室内を隠す）
 *  - 切断面をまたぐ（敷地の横の塀・生垣など、手前から奥へ続くもの）: 手前の部分が、切り口の正面（建物の幅の中）に
 *    入るときだけ隠す。建物の横を通るだけなら残す（奥の部分が、窓の外の背景になる。丸ごと消すと奥まで消える）
 * bbox = 建物の範囲（渡さなければ、またぐものは隠す）
 */
export function boxInFrontOfSection(box: THREE.Box3, sec: { nx: number; nz: number; d: number }, bbox?: THREE.Box3): boolean {
  const proj = (b: THREE.Box3, ax: number, az: number): [number, number] => [
    Math.min(ax * b.min.x, ax * b.max.x) + Math.min(az * b.min.z, az * b.max.z),
    Math.max(ax * b.min.x, ax * b.max.x) + Math.max(az * b.min.z, az * b.max.z),
  ];
  const [near, far] = proj(box, sec.nx, sec.nz);
  if (far <= sec.d + 0.2) return false;
  if (near >= sec.d - 0.2 || !bbox) return true;
  // またぐ: 切断面に沿った向きで、建物の幅（両側 0.3m のゆとり）に掛かるか
  const [u0, u1] = proj(box, -sec.nz, sec.nx);
  const [b0, b1] = proj(bbox, -sec.nz, sec.nx);
  return u1 > b0 - 0.3 && u0 < b1 + 0.3;
}

/**
 * 輪切り（高さ cutY で切って上から見る）で、植栽がカメラから見て建物（bbox の平面）の上に重なるか。
 * 樹冠の数点とカメラを結ぶ線が、切る高さで建物の範囲に落ちれば重なる。切る高さより低い植栽は重ならない
 */
export function plantCoversCut(pl: { x: number; z: number; r: number; top: number }, cutY: number, cam: THREE.Vector3, bbox: THREE.Box3): boolean {
  if (pl.top <= cutY + 0.3) return false;
  const m = 0.15;
  const k = pl.r * 0.7;
  for (const y of [pl.top, (pl.top + cutY) / 2])
    for (const [dx, dz] of [[0, 0], [k, 0], [-k, 0], [0, k], [0, -k]]) {
      if (cam.y <= y + 0.05) continue;
      const t = (cam.y - cutY) / (cam.y - y);
      const x = cam.x + (pl.x + dx - cam.x) * t;
      const z = cam.z + (pl.z + dz - cam.z) * t;
      if (x > bbox.min.x - m && x < bbox.max.x + m && z > bbox.min.z - m && z < bbox.max.z + m) return true;
    }
  return false;
}

/** 切断表示（null = 切っていない）。section = 断面、cutY = 輪切りの高さ */
export type PlantCut = { section: { nx: number; nz: number; d: number } } | { cutY: number } | null;

/**
 * 切断表示のとき、隠す植栽・添景（true = 隠す）。画面（viewer）は、この答えのとおりに出し入れする。
 *  - 断面: 切断面より取り除く側に掛かる木、切り口の前に立つ塀・生垣・物
 *  - 輪切り: 切る高さより高い木のうち、カメラから見て建物の上に重なるもの（塀・物は隠さない）
 * globalThis.__NO_PLANT_CUT で、元の振る舞い（切断表示でも全部描く）に戻す
 */
export function hiddenForCut(
  plants: { x: number; z: number; r: number; top: number }[],
  props: { box: THREE.Box3 }[],
  cut: PlantCut,
  cam: THREE.Vector3,
  bbox: THREE.Box3 | undefined,
): { plants: boolean[]; props: boolean[] } {
  const c = (globalThis as { __NO_PLANT_CUT?: boolean }).__NO_PLANT_CUT ? null : cut;
  const sec = c && 'section' in c ? c.section : null;
  const cutY = c && 'cutY' in c ? c.cutY : null;
  return {
    plants: plants.map((pl) => (sec ? plantInFrontOfSection(pl, sec) : cutY != null && bbox ? plantCoversCut(pl, cutY, cam, bbox) : false)),
    props: props.map((pr) => !!sec && boxInFrontOfSection(pr.box, sec, bbox)),
  };
}
