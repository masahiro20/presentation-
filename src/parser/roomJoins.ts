/**
 * 図面ではひと続き・別の部屋なのに、読みの都合で分かれた／名前の付いた区画の後始末（チケット 46）。
 *
 * 1. 玄関の框の線が、框の先まで「壁」に延びて、ホールが 2 つに割れる:
 *    室名の無い（推定の）ホールと、室名のあるホールの境が、幅いっぱいの戸の無い開口だけ → 1 つのホールにして、境の壁と開口を外す。
 *    机などの注記の語（用途の分からない室名）が名前になった 2㎡ 未満の区画も、ホールとの境に壁が無ければホールの一部。
 * 2. 階段の手前の土間が「階段」の部屋になる: 「階段」の部屋に階段も「階段」の字も無く、床にタイルの目地が通っている → 土間。
 */
import type { Opening, Room, Stair, Vec2, Wall } from '../core/types';
import { isDomaRoom } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { isSpecialRoomName } from './labels';
import { isTiledBox } from './weakWallLines';

const EPS = 12;

/** 推定のホール r の 1 辺が、ホール h の辺の中にすっぽり入る所（つなぐ辺） */
function sharedEdge(r: Vec2[], h: Vec2[]): { ri: number; hi: number; len: number } | null {
  let best: { ri: number; hi: number; len: number } | null = null;
  r.forEach((a, ri) => {
    const b = r[(ri + 1) % r.length];
    h.forEach((p, hi) => {
      const q = h[(hi + 1) % h.length];
      const L = Math.hypot(q.x - p.x, q.y - p.y);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < len - 2 * EPS || len < 600) return;
      const on = (s: Vec2) => {
        const t = ((s.x - p.x) * (q.x - p.x) + (s.y - p.y) * (q.y - p.y)) / L;
        return Math.abs(((s.x - p.x) * (q.y - p.y) - (s.y - p.y) * (q.x - p.x)) / L) < EPS && t > -EPS && t < L + EPS;
      };
      if (on(a) && on(b) && (!best || len > best.len)) best = { ri, hi, len };
    });
  });
  return best;
}

export function joinSplitHalls(rooms: Room[], walls: Wall[], openings: Opening[], stairs: Stair[]): string[] {
  if ((globalThis as { __NO_HALL_JOIN?: boolean }).__NO_HALL_JOIN) return [];
  const joined: string[] = [];
  for (const r of [...rooms]) {
    // 家具・造作の注記の語が名前になった、2㎡ 未満の区画（用途の分からない室名）。ホールとの境に壁が 1 本も無いときだけつなぐ
    const note = r.type === 'other' && r.area < 2 && !r.labeledTatami && !isSpecialRoomName(r.name) && !isDomaRoom(r) && !/土間/.test(r.name);
    if (!note && (r.type !== 'hall' || !r.inferred)) continue;
    // 階段の通る区画は、階段の部屋の始末（stairRooms.ts）に任せる
    if (stairs.some((s) => pointInPolygon({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 }, r.polygon))) continue;
    for (const h of rooms) {
      if (h === r || h.type !== 'hall' || h.inferred) continue;
      const e = sharedEdge(r.polygon, h.polygon);
      if (!e) continue;
      const a = r.polygon[e.ri];
      const b = r.polygon[(e.ri + 1) % r.polygon.length];
      // 境に載っている壁: 壁の端までの「戸の無い開口」が境をまるごと覆っている壁 1 本だけ
      const on = walls.filter((w) => {
        const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
        const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
        const off = (p: Vec2) => Math.abs((p.x - w.a.x) * u.y - (p.y - w.a.y) * u.x);
        const t = [a, b].map((p) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y).sort((x, y) => x - y);
        return off(a) < 100 && off(b) < 100 && t[1] > 100 && t[0] < L - 100;
      });
      const connect = () => {
        // 部屋をつなぐ（h の辺の途中に、r の残りの頂点を挟む）
        const rest: Vec2[] = [];
        for (let k = 1; k <= r.polygon.length; k++) rest.push(r.polygon[(e.ri + k) % r.polygon.length]);
        const p = h.polygon[e.hi];
        if (Math.hypot(rest[0].x - p.x, rest[0].y - p.y) > Math.hypot(rest[rest.length - 1].x - p.x, rest[rest.length - 1].y - p.y)) rest.reverse();
        h.polygon = [...h.polygon.slice(0, e.hi + 1), ...rest, ...h.polygon.slice(e.hi + 1)].filter((q, i, all) => {
          const prev = all[(i + all.length - 1) % all.length];
          return Math.hypot(q.x - prev.x, q.y - prev.y) > 1;
        });
        h.area = Math.round((h.area + r.area) * 100) / 100;
        rooms.splice(rooms.indexOf(r), 1);
        joined.push(h.name);
      };
      if (note) {
        if (on.length) continue;
        connect();
        break;
      }
      if (on.length !== 1) continue;
      const w = on[0];
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const [s0, s1] = [a, b].map((p) => (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y).sort((x, y) => x - y);
      const op = openings.find((o) => o.wallId === w.id && o.kind === 'open' && o.t0 < s0 + 80 && o.t1 > s1 - 80);
      if (!op) continue;
      const atStart = s0 < 80 && op.t0 < 80;
      const atEnd = s1 > L - 80 && op.t1 > L - 80;
      if (!atStart && !atEnd) continue;
      connect();
      // 境の壁を、つないだ分だけ短くする
      if (atStart && s1 < L - 100) {
        w.a = { x: w.a.x + u.x * s1, y: w.a.y + u.y * s1 };
        w.joinedA = false;
        for (const o of openings) if (o.wallId === w.id) (o.t0 = Math.max(0, o.t0 - s1)), (o.t1 -= s1);
      } else if (atEnd && s0 > 100) {
        w.b = { x: w.a.x + u.x * s0, y: w.a.y + u.y * s0 };
        w.joinedB = false;
        op.t1 = Math.min(op.t1, s0);
      } else {
        walls.splice(walls.indexOf(w), 1);
        for (let k = openings.length - 1; k >= 0; k--) if (openings[k].wallId === w.id) openings.splice(k, 1);
      }
      // つないだ境にあった開口の切れ端（壁の柱ほどの幅）は残さない
      for (let k = openings.length - 1; k >= 0; k--) if (openings[k] === op && op.t1 - op.t0 < 150) openings.splice(k, 1);
      break;
    }
  }
  return joined;
}

export function domaBeforeStairs(rooms: Room[], stairs: Stair[], texts: { str: string; x: number; y: number }[], segs: { a: Vec2; b: Vec2; source?: string; dashed?: boolean }[]): number {
  if ((globalThis as { __NO_DOMA_BEFORE_STAIRS?: boolean }).__NO_DOMA_BEFORE_STAIRS) return 0;
  let n = 0;
  for (const r of rooms) {
    if (r.type !== 'stairs' || !rooms.some((o) => o !== r && o.type === 'stairs')) continue;
    if (texts.some((t) => /階段/.test(t.str) && pointInPolygon(t, r.polygon))) continue;
    const xs = r.polygon.map((p) => p.x);
    const ys = r.polygon.map((p) => p.y);
    const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    // 階段が部屋の中に 1 割も入っていない
    let all = 0;
    let on = 0;
    for (let x = box.minX + 50; x < box.maxX; x += 100)
      for (let y = box.minY + 50; y < box.maxY; y += 100)
        if (pointInPolygon({ x, y }, r.polygon)) {
          all++;
          if (stairs.some((s) => x > s.minX && x < s.maxX && y > s.minY && y < s.maxY)) on++;
        }
    if (!all || on / all > 0.1) continue;
    if (!isTiledBox({ ...box, treadOrient: 'h' }, segs)) continue;
    r.name = '土間';
    r.type = 'other';
    r.inferred = true;
    delete r.stairDir;
    n++;
  }
  return n;
}

/** 名前の無い区画をキッチンの隣なので「パントリー」と推定したが、同じ形の椅子が 2 脚以上並んでいる → 机の部屋（書斎） */
export function studyWithChairs(rooms: Room[], cands: { cx: number; cy: number; w: number; h: number; roomId: string; kind?: string }[]): number {
  if ((globalThis as { __NO_CHAIR_STUDY?: boolean }).__NO_CHAIR_STUDY) return 0;
  let n = 0;
  for (const r of rooms) {
    if (!r.inferred || r.type !== 'storage') continue;
    const cs = cands.filter((c) => c.roomId === r.id && !c.kind && Math.min(c.w, c.h) >= 400 && Math.max(c.w, c.h) <= 700);
    if (!cs.some((a) => cs.some((b) => b !== a && Math.abs(a.w - b.w) < 15 && Math.abs(a.h - b.h) < 15 && (Math.abs(a.cx - b.cx) < 30 || Math.abs(a.cy - b.cy) < 30)))) continue;
    r.name = '書斎';
    r.type = 'study';
    n++;
  }
  return n;
}
