/**
 * 片側が開いた部屋を閉じる（読み方のスイッチ openSideRoom）。
 *
 * 1. 室名の字があるのにどの部屋にも入っていない所: 字から全方向を見て、壁に当たる向きが大半で、当たらない向きがひと続きなら、
 *    開いた側を、短い方の壁の端の線で閉じて 1 部屋にする（車の出入り側に壁も戸も無いビルトインガレージなど）
 * 2. 部屋の 1 辺に壁が無く、そのすぐ先（650mm まで）に平行な壁があって間に何も無い所: 辺を壁まで広げる（棚の線で止まった収納など）
 */
import type { Room, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { interiorPoint, pointInPolygon, polygonArea, removeCollinear, simplifyClosed } from '../core/geometry';
import { classifyRoomName } from './labels';
import { cleanRoomName } from './assemble';

type Texts = readonly { str: string; x: number; y: number }[];
const trace = (s: string) => (globalThis as { __cueTrace?: string[] }).__cueTrace?.push(s);
const area = (p: Vec2[]) => Math.round(Math.abs(polygonArea(p)) / 1e4) / 100;

/** 点から向き a（ラジアン）に見て、最初に当たる壁の芯 */
function look(p: Vec2, a: number, walls: Wall[], far: number): Vec2 | null {
  const u = { x: Math.cos(a), y: Math.sin(a) };
  let best = far;
  for (const w of walls) {
    const d = { x: w.b.x - w.a.x, y: w.b.y - w.a.y };
    const k = u.x * d.y - u.y * d.x;
    if (Math.abs(k) < 1e-6) continue;
    const t = ((w.a.x - p.x) * d.y - (w.a.y - p.y) * d.x) / k;
    const v = ((w.a.x - p.x) * u.y - (w.a.y - p.y) * u.x) / k;
    if (t > 0 && t < best && v >= 0 && v <= 1) best = t;
  }
  return best < far ? { x: p.x + u.x * best, y: p.y + u.y * best } : null;
}

export function closeOpenRooms(rooms: Room[], walls: Wall[], texts: Texts, level: number): string[] {
  const said: string[] = [];
  const STEP = 360;
  for (const t of texts) {
    const name = cleanRoomName(t.str);
    const type = name ? classifyRoomName(name) : null;
    if (!name || !type || (OUTDOOR_TYPES.includes(type) && type !== 'garage') || type === 'stairs' || type === 'void') continue;
    if (rooms.some((r) => pointInPolygon(t, r.polygon) || (r.name === name && r.type === type))) continue;
    const hit = Array.from({ length: STEP }, (_, i) => look(t, (i / STEP) * Math.PI * 2, walls, 12000));
    // 当たらない向きのかたまり（10 度までの切れ目は柱・壁の隙間）
    const gaps: { from: number; n: number }[] = [];
    for (let i = 0; i < STEP; i++) {
      if (hit[i] || !hit[(i + STEP - 1) % STEP]) continue;
      let n = 1;
      while (n < STEP && !hit[(i + n) % STEP]) n++;
      gaps.push({ from: i, n });
    }
    const wide = gaps.filter((g) => g.n > 10);
    const none = hit.filter((q) => !q).length;
    trace(`室名だけ ${name} 当たらない ${none} 度 ${wide.length} か所`);
    if (none > 130 || wide.length > 1) continue;
    const put = (poly: Vec2[], how: string) => {
      const m2 = area(poly);
      const min = type === 'garage' ? 10 : 0.2;
      if (poly.length < 3 || m2 < min || m2 > 120 || rooms.some((r) => pointInPolygon(interiorPoint(r.polygon), poly) || pointInPolygon(interiorPoint(poly), r.polygon))) return;
      rooms.push({ id: `F${level}-${wide.length ? 'RO' : 'RS'}${rooms.length + 1}`, name, type, polygon: poly, area: m2, labelPos: { x: t.x, y: t.y } });
      said.push(`「${name}」${how} 1 部屋（${m2.toFixed(1)}㎡）としました（要確認）`);
    };
    if (!wide.length) {
      // 四方とも壁・戸で囲まれているのに、小さくて部屋にならなかった所
      put(removeCollinear(simplifyClosed(hit.filter((p): p is Vec2 => !!p), 30), 5), 'は、壁と戸で囲まれた小さい所を');
      continue;
    }
    const g = wide[0];
    let e0 = hit[(g.from + STEP - 1) % STEP]!;
    let e1 = hit[(g.from + g.n) % STEP]!;
    // 開いた側: 横に開くなら縦の、縦に開くなら横の線で、短い方の壁の端にそろえる
    const across = Math.abs(e1.x - e0.x) >= Math.abs(e1.y - e0.y) ? 'y' : 'x';
    const lim = Math.abs(e0[across] - t[across]) < Math.abs(e1[across] - t[across]) ? e0[across] : e1[across];
    const beyond = (p: Vec2) => (p[across] - lim) * Math.sign(lim - t[across]) > 0;
    const back = (p: Vec2): Vec2 => (beyond(p) ? { ...p, [across]: lim } : p);
    e0 = back(e0);
    e1 = back(e1);
    const ring = Array.from({ length: STEP - g.n }, (_, i) => hit[(g.from + g.n + i) % STEP]).filter((p): p is Vec2 => !!p).map(back);
    const poly = removeCollinear(simplifyClosed([e1, ...ring, e0], 60), 5);
    put(poly, 'は 1 辺に壁も戸も描かれていないので、壁の端の線で閉じて');
  }
  return said;
}

/** 壁の無い辺を、すぐ先の平行な壁まで広げる */
export function growToWalls(rooms: Room[], walls: Wall[]): string[] {
  const said: string[] = [];
  for (const r of rooms) {
    if (OUTDOOR_TYPES.includes(r.type) || r.type === 'stairs' || r.type === 'void') continue;
    for (let i = 0; i < r.polygon.length; i++) {
      const n = r.polygon.length;
      const [a, b] = [r.polygon[i], r.polygon[(i + 1) % n]];
      const k = Math.abs(a.x - b.x) < 3 ? 'x' : Math.abs(a.y - b.y) < 3 ? 'y' : null;
      if (!k) continue;
      const o = k === 'x' ? 'y' : 'x';
      const [lo, hi] = [Math.min(a[o], b[o]), Math.max(a[o], b[o])];
      if (hi - lo < 600) continue;
      const cover = (at: number, tol: number) => {
        let s = 0;
        for (let t = lo + 25; t < hi; t += 50) if (walls.some((w) => Math.abs(w.a[k] - w.b[k]) < 3 && Math.abs(w.a[k] - at) <= tol && Math.min(w.a[o], w.b[o]) - 70 <= t && Math.max(w.a[o], w.b[o]) + 70 >= t)) s += 50;
        return s / (hi - lo);
      };
      if (cover(a[k], 100) > 0.1) continue;
      const mid = { [k]: a[k], [o]: (lo + hi) / 2 } as unknown as Vec2;
      const dir = pointInPolygon({ ...mid, [k]: a[k] + 20 }, r.polygon) ? -1 : 1;
      const to = walls
        .filter((w) => Math.abs(w.a[k] - w.b[k]) < 3 && (w.a[k] - a[k]) * dir > 100 && (w.a[k] - a[k]) * dir <= 650)
        .map((w) => w.a[k])
        .sort((p, q) => (p - q) * dir)
        .find((at) => cover(at, 5) > 0.85);
      if (to == null) continue;
      // 間に、ほかの部屋も、辺に直角な壁も無い
      const strip = (f: number, g: number) => ({ [k]: a[k] + (to - a[k]) * f, [o]: lo + (hi - lo) * g }) as unknown as Vec2;
      if ([0.2, 0.5, 0.8].some((f) => [0.1, 0.5, 0.9].some((g) => rooms.some((q) => q !== r && pointInPolygon(strip(f, g), q.polygon))))) continue;
      const moved = (p: Vec2) => ({ ...p, [k]: to });
      const next = [...r.polygon];
      next[i] = moved(a);
      next[(i + 1) % n] = moved(b);
      const before = r.area;
      r.polygon = removeCollinear(next, 2);
      r.area = area(r.polygon);
      trace(`広げる ${r.name} ${before}→${r.area}`);
      said.push(`「${r.name}」の壁の無い辺を、すぐ先の壁まで広げました（${before.toFixed(1)}→${r.area.toFixed(1)}㎡。要確認）`);
      break;
    }
  }
  return said;
}
