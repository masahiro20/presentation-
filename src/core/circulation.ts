/**
 * 暮らしの動線: 部屋どうしのつながり（戸・開口の位置）から、毎日の動き（朝・帰宅・洗濯・買い物）の経路と長さを出す。
 *
 * 見る人（お客様）: 平面図の上の矢印と「約 6 m・9 歩」で、要望（寝室とトイレは近く・回遊）が体で分かる。
 * 使う人（設計士）: 動線の長さを数字で言える。ご要望との照合の「近さ」の根拠にもなる。
 *
 * 経路は部屋のつながりの最短（部屋の中心 → 戸 → 次の部屋の中心）。階をまたぐ動きは階段の部屋を経由する。
 */
import { isMidStair } from './midLevels';
import { stairFrame } from './stairs';
import { pointInPolygon } from './geometry';
import { ROOM_TYPE_LABEL, type BuildingModel, type Floor, type Room, type RoomType, type Vec2 } from './types';

export interface RouteLeg {
  level: number;
  /** 図面座標 (mm) の折れ線 */
  points: Vec2[];
  rooms: string[];
}

export interface Route {
  id: string;
  title: string;
  /** お客様向けのひとこと */
  caption: string;
  from: Room;
  to: Room;
  legs: RouteLeg[];
  /** 長さ m（階段の上り下りは 1 階分 4 m として足す） */
  meters: number;
  steps: number;
  /** 通った部屋の名前（出発を含む） */
  via: string[];
}

interface Node {
  key: string;
  room: Room;
  floor: Floor;
  c: Vec2;
}
interface Edge {
  to: string;
  /** 通る戸の位置（図面 mm） */
  at: Vec2;
  cost: number;
  stairs?: boolean;
}

const centroid = (poly: Vec2[]): Vec2 => {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const w = p.x * q.y - q.x * p.y;
    a += w;
    cx += (p.x + q.x) * w;
    cy += (p.y + q.y) * w;
  }
  if (Math.abs(a) < 1) return { x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length };
  return { x: cx / (3 * a), y: cy / (3 * a) };
};
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const roomAt = (f: Floor, p: Vec2): Room | null => f.rooms.find((r) => pointInPolygon(p, r.polygon)) ?? null;

/** 途中の高さの床に着く階段（中心が hit の中）から、床を渡って上の階に着いた先の部屋。途中の床につながらない階段は undefined */
function midArrival(lo: Floor, hi: Floor, hit: (p: Vec2) => boolean): Room | undefined {
  const into = lo.stairs.find((s) => s.goesUp && isMidStair(s) && s.toMid != null && hit({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 }));
  const out = into && lo.stairs.find((s) => s.goesUp && s.fromMid === into.toMid);
  if (!out) return undefined;
  const F = stairFrame(out);
  return roomAt(hi, { x: F.o.x + F.u.x * (F.Ls + 300) + (F.r.x * F.Lt) / 2, y: F.o.y + F.u.y * (F.Ls + 300) + (F.r.y * F.Lt) / 2 }) ?? undefined;
}

/** 部屋のつながり（同じ階は戸・開口で、階は階段の区画どうしで） */
export function roomGraph(model: BuildingModel): { nodes: Map<string, Node>; edges: Map<string, Edge[]> } {
  const nodes = new Map<string, Node>();
  const edges = new Map<string, Edge[]>();
  const add = (a: string, b: string, at: Vec2, cost: number, stairs = false) => {
    (edges.get(a) ?? edges.set(a, []).get(a)!).push({ to: b, at, cost, stairs });
    (edges.get(b) ?? edges.set(b, []).get(b)!).push({ to: a, at, cost, stairs });
  };
  for (const f of model.floors) {
    for (const r of f.rooms) if (r.type !== 'void') nodes.set(`${f.level}:${r.id}`, { key: `${f.level}:${r.id}`, room: r, floor: f, c: centroid(r.polygon) });
    for (const o of f.openings) {
      if (o.kind === 'window') continue;
      const w = f.walls.find((q) => q.id === o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const off = w.thickness / 2 + 250;
      /** 開口の、壁に沿った位置 t の両側の部屋 */
      const pairAt = (t: number) => {
        const at = { x: w.a.x + ux * t, y: w.a.y + uy * t };
        const ra = roomAt(f, { x: at.x - uy * off, y: at.y + ux * off });
        const rb = roomAt(f, { x: at.x + uy * off, y: at.y - ux * off });
        if (!ra || !rb || ra === rb) return null;
        const ka = `${f.level}:${ra.id}`;
        const kb = `${f.level}:${rb.id}`;
        if (!nodes.has(ka) || !nodes.has(kb)) return null;
        return { ka, kb, at, key: ka < kb ? `${ka}|${kb}` : `${kb}|${ka}` };
      };
      const link = (p: NonNullable<ReturnType<typeof pairAt>>) => add(p.ka, p.kb, p.at, dist(nodes.get(p.ka)!.c, p.at) + dist(p.at, nodes.get(p.kb)!.c));
      const mid = pairAt((o.t0 + o.t1) / 2);
      if (mid) link(mid);
      // 幅の広い建具なしの開口（1.2m 以上）は、2 つ以上の部屋にまたがることがある（階段の昇り口とホールが並んで玄関に面する、など）。
      // 真ん中の両側だけを結ぶと、端の部屋へは真ん中の部屋を通る経路になる（舟橋様邸: 玄関 → 階段 → ホール）。
      // 開口に沿って 10cm ごとに両側の部屋を見て、50cm 以上続く組はすべて結ぶ
      if (o.kind === 'open' && o.t1 - o.t0 >= 1200 && !(globalThis as { __NO_WIDE_OPEN_LINKS?: boolean }).__NO_WIDE_OPEN_LINKS) {
        const done = new Set<string>(mid ? [mid.key] : []);
        let run: { key: string; t0: number; t1: number } | null = null;
        const flush = () => {
          if (run && run.t1 - run.t0 >= 500 && !done.has(run.key)) {
            const p = pairAt((run.t0 + run.t1) / 2);
            if (p && p.key === run.key) {
              link(p);
              done.add(run.key);
            }
          }
          run = null;
        };
        for (let t = o.t0 + 50; t <= o.t1 - 50 + 1e-6; t += 100) {
          const p = pairAt(t);
          if (run && p && p.key === run.key) run.t1 = t;
          else {
            flush();
            if (p) run = { key: p.key, t0: t, t1: t };
          }
        }
        flush();
      }
    }
    // 壁の無い開き（LDK と階段ホールが一続きなど）: 隣接して辺を共有する部屋は、間に戸が無くても行き来できる扱いにする
    for (const a of f.rooms)
      for (const b of f.rooms) {
        if (a.id >= b.id || a.type === 'void' || b.type === 'void') continue;
        const ka = `${f.level}:${a.id}`;
        const kb = `${f.level}:${b.id}`;
        if (edges.get(ka)?.some((e) => e.to === kb)) continue;
        // 共有する辺を全部見て、壁の無い区間が半間（455）以上続く所があれば行き来できる
        // （酒井様邸: 玄関とホールの長いほうの境界は 1,000 の壁、短いほうの境界は壁なし。長いほうの中点だけ見て「壁あり」になっていた）
        const pass = openStretch(sharedEdges(a.polygon, b.polygon), f.walls);
        if (!pass) continue;
        add(ka, kb, pass, dist(nodes.get(ka)!.c, pass) + dist(pass, nodes.get(kb)!.c));
      }
  }
  // 階段: 下の階の階段の区画と、上の階で同じ位置にある階段の区画をつなぐ
  for (let i = 0; i + 1 < model.floors.length; i++) {
    const lo = model.floors[i];
    const hi = model.floors[i + 1];
    const stairsLo = lo.rooms.filter((r) => r.type === 'stairs');
    const stairsHi = hi.rooms.filter((r) => r.type === 'stairs' || r.type === 'hall');
    for (const s of stairsLo) {
      const c = centroid(s.polygon);
      const mid = midArrival(lo, hi, (p) => pointInPolygon(p, s.polygon));
      const up = mid ?? stairsHi.filter((r) => pointInPolygon(c, r.polygon) || dist(centroid(r.polygon), c) < 2500).sort((p, q) => dist(centroid(p.polygon), c) - dist(centroid(q.polygon), c))[0];
      if (!up) continue;
      add(`${lo.level}:${s.id}`, `${hi.level}:${up.id}`, c, 4000, true);
    }
    // 階段の区画が無い階段（階段下の物入の名前が付いた区画・LDK の中の階段）: 階段の矩形の位置で代用
    for (const st of lo.stairs) {
      // 途中の高さの床から出る階段は、下の階の部屋からは入れない（下から着く側の階段が、上の階までの道になる）
      if (isMidStair(st) && st.fromMid != null) continue;
      const c = { x: (st.minX + st.maxX) / 2, y: (st.minY + st.maxY) / 2 };
      if (stairsLo.some((r) => pointInPolygon(c, r.polygon))) continue;
      if (stairsLo.length && st.goesUp === false) continue;
      // 同じ位置が吹抜（階段の上の吹抜の名前が付いた区画。舟橋様邸 2 階）・区画なしなら、階段の先はいちばん近い階段・ホール
      const landing = (f: Floor): Room | undefined => {
        const r = roomAt(f, c);
        if (r && r.type !== 'void') return r;
        return f.rooms.filter((q) => q.type === 'stairs' || q.type === 'hall').sort((p, q) => dist(centroid(p.polygon), c) - dist(centroid(q.polygon), c))[0];
      };
      const a = landing(lo);
      const b = midArrival(lo, hi, (p) => p.x === c.x && p.y === c.y) ?? landing(hi);
      if (!a || !b) continue;
      const ka = `${lo.level}:${a.id}`;
      const kb = `${hi.level}:${b.id}`;
      if (edges.get(ka)?.some((e) => e.to === kb && e.stairs)) continue;
      add(ka, kb, c, 4000, true);
    }
  }
  return { nodes, edges };
}

/**
 * 2 つの部屋が共有する辺（同一直線上で重なる区間）を全部。300 mm 未満は除く。
 * 細い線（階段の手すり・框の線）で区切られた区画どうしは、輪郭がその線の幅だけ重なり、向かい合う辺が平行に最大 12cm ほどずれる
 * （市岡様邸 1 階: 階段の昇り口と玄関ホール）。140mm までのずれは同じ辺として扱い、区間は 2 本の辺の真ん中の線で返す（gap = ずれ）
 */
function sharedEdges(a: Vec2[], b: Vec2[]): { a: Vec2; b: Vec2; len: number; gap: number }[] {
  const out: { a: Vec2; b: Vec2; len: number; gap: number }[] = [];
  const noGap = !!(globalThis as { __NO_GAP_EDGES?: boolean }).__NO_GAP_EDGES;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const r = b[j];
      const s = b[(j + 1) % b.length];
      // 同一直線上で重なる長さ
      const L = dist(p, q);
      if (L < 1) continue;
      const ux = (q.x - p.x) / L;
      const uy = (q.y - p.y) / L;
      const off = (v: Vec2) => (v.x - p.x) * -uy + (v.y - p.y) * ux;
      const or = off(r);
      const os = off(s);
      // ずれが 60 以内（今までどおり）か、平行で（両端のずれの差が 60 以内）ずれが 140 以内
      const exact = Math.abs(or) <= 60 && Math.abs(os) <= 60;
      if (!exact && (noGap || Math.abs(or) > 140 || Math.abs(os) > 140 || Math.abs(or - os) > 60)) continue;
      const t0 = Math.max(0, Math.min((r.x - p.x) * ux + (r.y - p.y) * uy, (s.x - p.x) * ux + (s.y - p.y) * uy));
      const t1 = Math.min(L, Math.max((r.x - p.x) * ux + (r.y - p.y) * uy, (s.x - p.x) * ux + (s.y - p.y) * uy));
      if (t1 - t0 < 300) continue;
      const gap = (or + os) / 2;
      // ずれが 60 以内なら今までどおり a の辺の上、それより離れていれば 2 本の辺の真ん中の線
      const h = Math.abs(gap) > 60 ? gap / 2 : 0;
      out.push({ a: { x: p.x + ux * t0 - uy * h, y: p.y + uy * t0 + ux * h }, b: { x: p.x + ux * t1 - uy * h, y: p.y + uy * t1 + ux * h }, len: t1 - t0, gap: Math.abs(gap) > 60 ? Math.abs(gap) : 0 });
    }
  }
  return out.sort((x, y) => y.len - x.len);
}

/** 共有辺のうち、壁の無い区間が 455 以上続く所の中点（通れる所）。無ければ null。ずれた辺（gap）は、2 本の辺の間のどこかに壁があれば壁あり */
function openStretch(edges: { a: Vec2; b: Vec2; len: number; gap?: number }[], walls: { a: Vec2; b: Vec2 }[]): Vec2 | null {
  for (const e of edges) {
    const n = Math.max(1, Math.round(e.len / 150));
    const at = (t: number) => ({ x: e.a.x + (e.b.x - e.a.x) * t, y: e.a.y + (e.b.y - e.a.y) * t });
    const near = 100 + (e.gap ?? 0) / 2;
    let run = 0;
    for (let i = 0; i < n; i++) {
      const p = at((i + 0.5) / n);
      if (walls.some((w) => distToSeg(p, w.a, w.b) < near)) {
        run = 0;
        continue;
      }
      run++;
      if ((run * e.len) / n >= 455) return at((i + 1 - run / 2) / n);
    }
  }
  return null;
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
}

/** 最短経路（ダイクストラ）。戻り値は通った節点と戸の位置 */
function shortest(g: ReturnType<typeof roomGraph>, from: string, to: string): { keys: string[]; ats: (Vec2 | null)[]; cost: number } | null {
  const dist0 = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, { k: string; at: Vec2 }>();
  const done = new Set<string>();
  while (true) {
    let cur: string | null = null;
    let best = Infinity;
    for (const [k, d] of dist0) if (!done.has(k) && d < best) {
      best = d;
      cur = k;
    }
    if (cur == null) break;
    if (cur === to) break;
    done.add(cur);
    for (const e of g.edges.get(cur) ?? []) {
      const nd = best + e.cost;
      if (nd < (dist0.get(e.to) ?? Infinity)) {
        dist0.set(e.to, nd);
        prev.set(e.to, { k: cur, at: e.at });
      }
    }
  }
  if (!dist0.has(to)) return null;
  const keys: string[] = [to];
  const ats: (Vec2 | null)[] = [null];
  let k = to;
  while (k !== from) {
    const p = prev.get(k)!;
    keys.unshift(p.k);
    ats.unshift(p.at);
    k = p.k;
  }
  return { keys, ats, cost: dist0.get(to)! };
}

type Cand = { key: string; room: Room; floor: Floor };
const candidates = (model: BuildingModel, types: RoomType[], re?: RegExp): Cand[] => {
  const c: Cand[] = [];
  for (const f of model.floors) for (const r of f.rooms) if (types.includes(r.type) || (re && re.test(r.name))) c.push({ key: `${f.level}:${r.id}`, room: r, floor: f });
  return c.sort((a, b) => b.room.area - a.room.area);
};

/** 毎日の動線（図面にある部屋だけ）。各立ち寄り先は、前の場所からいちばん近い部屋を選ぶ（2 階の寝室なら 2 階のトイレ） */
export function dailyRoutes(model: BuildingModel): Route[] {
  const g = roomGraph(model);
  const out: Route[] = [];
  const bed = candidates(model, ['bedroom']);
  const wc = candidates(model, ['toilet']);
  const wash = candidates(model, ['washroom']);
  const kit = candidates(model, ['kitchen', 'ldk', 'dining']);
  const ent = candidates(model, ['entrance']);
  const ldk = candidates(model, ['ldk', 'living']);
  const dry = candidates(model, ['balcony'], /ランドリー|物干|サンルーム|洗濯/);
  const pantry = candidates(model, [], /パントリー|pantry|土間収納|食品庫/i);
  const defs: { id: string; title: string; caption: string; stops: Cand[][] }[] = [
    { id: 'morning', title: '朝の動線', caption: '起きてから、トイレ・洗面を済ませてキッチンへ', stops: [bed, wc, wash, kit] },
    { id: 'home', title: '帰宅の動線', caption: '玄関から手を洗ってリビングへ', stops: [ent, wash, ldk] },
    { id: 'laundry', title: '洗濯の動線', caption: '洗面・脱衣から干す場所へ', stops: [wash, dry] },
    { id: 'shopping', title: '買い物の動線', caption: '玄関からキッチン・パントリーへ', stops: [ent, pantry.length ? pantry : kit] },
  ];
  for (const d of defs) {
    if (d.stops.some((c) => !c.length)) continue;
    // 出発は候補のいちばん広い部屋。以降は前の場所から最短のもの
    const picked: Cand[] = [d.stops[0][0]];
    const paths: NonNullable<ReturnType<typeof shortest>>[] = [];
    let ok = true;
    for (let i = 1; i < d.stops.length; i++) {
      let best: { c: Cand; sp: NonNullable<ReturnType<typeof shortest>> } | null = null;
      for (const c of d.stops[i]) {
        if (c.key === picked[picked.length - 1].key) {
          best = { c, sp: { keys: [c.key], ats: [null], cost: 0 } };
          break;
        }
        const sp = shortest(g, picked[picked.length - 1].key, c.key);
        if (sp && (!best || sp.cost < best.sp.cost)) best = { c, sp };
      }
      if (!best) {
        ok = false;
        break;
      }
      picked.push(best.c);
      paths.push(best.sp);
    }
    if (!ok) continue;
    const legs: RouteLeg[] = [];
    let meters = 0;
    const via: string[] = [picked[0].room.name || ROOM_TYPE_LABEL[picked[0].room.type]];
    for (const sp of paths) {
      if (sp.keys.length < 2) continue;
      let curLevel = g.nodes.get(sp.keys[0])!.floor.level;
      let pts: Vec2[] = [g.nodes.get(sp.keys[0])!.c];
      let rooms: string[] = [sp.keys[0]];
      const legStart = legs.length;
      for (let k = 1; k < sp.keys.length; k++) {
        const n = g.nodes.get(sp.keys[k])!;
        const at = sp.ats[k - 1]!;
        if (n.floor.level !== curLevel) {
          pts.push(at);
          legs.push({ level: curLevel, points: pts, rooms });
          curLevel = n.floor.level;
          pts = [at, n.c];
          rooms = [sp.keys[k]];
          meters += 4;
          continue;
        }
        pts.push(at, n.c);
        rooms.push(sp.keys[k]);
      }
      legs.push({ level: curLevel, points: pts, rooms });
      for (const leg of legs.slice(legStart)) for (let j = 1; j < leg.points.length; j++) meters += dist(leg.points[j - 1], leg.points[j]) / 1000;
      for (const k of sp.keys.slice(1)) {
        const nm = g.nodes.get(k)!.room.name || ROOM_TYPE_LABEL[g.nodes.get(k)!.room.type];
        if (via[via.length - 1] !== nm) via.push(nm);
      }
    }
    if (!legs.length) continue;
    out.push({ id: d.id, title: d.title, caption: d.caption, from: picked[0].room, to: picked[picked.length - 1].room, legs, meters: Math.round(meters * 10) / 10, steps: Math.max(1, Math.round(meters / 0.65)), via });
  }
  return out;
}

const ROUTE_COLORS: Record<string, string> = { morning: '#d9822b', home: '#2f7d4a', laundry: '#3b6fb6', shopping: '#8b5cf6' };
export const routeColor = (id: string) => ROUTE_COLORS[id] ?? '#444';

/** 平面図 SVG（floorPlanSvg の出力。座標は図面 mm）に動線の矢印を重ねる */
export function overlayRoutes(svg: string, level: number, routes: Route[]): string {
  const g: string[] = [];
  for (const r of routes) {
    const col = routeColor(r.id);
    for (const leg of r.legs) {
      if (leg.level !== level || leg.points.length < 2) continue;
      const d = leg.points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ');
      g.push(`<path d="${d}" fill="none" stroke="#fff" stroke-width="170" stroke-linejoin="round" stroke-linecap="round" opacity="0.85"/>`);
      g.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="80" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="260 160" marker-end="url(#rt-${r.id})"/>`);
      const s = leg.points[0];
      g.push(`<circle cx="${s.x.toFixed(0)}" cy="${s.y.toFixed(0)}" r="150" fill="${col}" stroke="#fff" stroke-width="40"/>`);
    }
  }
  if (!g.length) return svg;
  const defs = routes.map((r) => `<marker id="rt-${r.id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${routeColor(r.id)}"/></marker>`).join('');
  return svg.replace(/<\/svg>\s*$/, `<defs>${defs}</defs><g class="routes">${g.join('')}</g></svg>`);
}
